// Depuis docs/inscriptions : node --test --test-isolation=none tests/integration.test.mjs
// Chrome et Playwright locaux. CV77_BACKEND peut désigner une autre copie de confiance de 10C.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { canonique, codeAdministratif } from "../assets/js/demande.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const backend = process.env.CV77_BACKEND ||
  join(homedir(), "Google Drive", "CrécyVélo 77", "Adhesions", "apps-script-dev");
const dossier = join(backend, "tests");
const fichier = join(dossier, "dev.test.cjs");
// Le simulateur 10C ne publie pas d'exports. Charger ses définitions telles quelles,
// neutraliser uniquement l'inscription de ses 123 tests et exposer ses fixtures.
const charger = compileFunction(await readFile(fichier, "utf8") +
  "\nreturn { simulate, annual, renewalSimulation, sentInvitation, fakeKey, checkedHtml, onlyTestMail };",
  ["require", "__dirname"], { filename: fichier });
const fixtures = charger(id => id === "node:test" ? { test() {} } : require(id), dossier);
const lire = nom => readFile(new URL("../" + nom, import.meta.url));
const site = "https://form.example.invalid";
const base = site + "/inscriptions/";
const formulaire = base + "adhesion.html?annee=2027";
const destination = "https://script.google.com/macros/s/TEST_LOCAL_10E/exec";
const relais = "https://intermediaire.invalid/";
const origine = "https://recette-fictive.googleusercontent.com";
const voisine = "https://autre-fictive.googleusercontent.com";
let chrome;

before(async () => {
  chrome = await chromium.launch({ channel: process.env.CV77_CHROME || "chrome", headless: true,
    args: ["--disable-background-networking", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND"] });
});
after(async () => chrome?.close());

function opérateur(sim) {
  // Seuls le classeur, Session et les boîtes de dialogue sont simulés.
  sim.props.DEV_TRANSPORT_SECRET = fixtures.fakeKey.toString("base64url");
  sim.props.DEV_TRANSPORT_ADMIN_EMAIL = "agent@example.invalid";
  const état = { actif: sim.props.DEV_TRANSPORT_ADMIN_EMAIL };
  sim.api.Session.getActiveUser = () => ({ getEmail: () => état.actif });
  sim.api.SpreadsheetApp.getActiveSpreadsheet = () => ({ getId: () => sim.props.DEV_SPREADSHEET_ID });
  sim.settings.ui = {
    Button: { OK: 1, YES: 2 }, ButtonSet: { OK_CANCEL: 3, YES_NO: 4, OK: 5 },
    prompt: () => ({ getSelectedButton: () => 1, getResponseText: () => état.code }),
    alert(_titre, valeur, boutons) {
      if (boutons === 4) return 2;
      if (boutons === 5) état.ticket = valeur;
    }
  };
  return (code, actif = sim.props.DEV_TRANSPORT_ADMIN_EMAIL) => {
    état.actif = actif;
    état.code = code;
    sim.api.devIssueTicket_();
    const ticket = état.ticket;
    delete état.ticket;
    return ticket;
  };
}

// Projection du POST capturé dans les vues fournies par Apps Script. Le corps reste intact.
function événement(contents, type) {
  const champs = new URLSearchParams(contents);
  const parameters = Object.fromEntries([...champs.keys()].map(k => [k, champs.getAll(k)]));
  const length = Buffer.byteLength(contents);
  return { postData: { type, contents, length }, contentLength: length,
    parameter: Object.fromEntries(champs), parameters };
}

async function banc(t, options = {}) {
  const sim = options.sim ?? fixtures.simulate(fixtures.annual);
  const délivrer = opérateur(sim);
  const contexte = await chrome.newContext({ offline: true, deviceScaleFactor: options.ratio ?? 1, serviceWorkers: "block" });
  const page = await contexte.newPage();
  page.setDefaultTimeout(7500);
  const erreurs = [];
  const essais = [];
  let code, html, mode = options.mode;
  const secrets = [sim.props.DEV_TRANSPORT_SECRET, sim.props.DEV_PREFILL_SECRET, options.token].filter(Boolean);
  const fuite = s => secrets.some(v => s.includes(v));
  page.on("pageerror", () => erreurs.push("Erreur de page"));
  page.on("console", m => {
    if (fuite(m.text()) || m.text().includes("@example.invalid")) erreurs.push("Journal sensible");
  });
  t.after(async () => {
    await contexte.close();
    assert.deepEqual(erreurs, []);
  });
  await page.addInitScript(id => {
    if (window !== top) return;
    if (id) {
      const uuid = crypto.randomUUID.bind(crypto);
      let premier = true;
      crypto.randomUUID = () => premier ? (premier = false, id) : uuid();
    }
    window.observations = [];
    addEventListener("message", e => {
      const d = e.data;
      if (!d?.status) return;
      let chemin = false;
      try { chemin = e.source === frames[0].frames[0].frames[0]; } catch {}
      window.observations.push({ origine: e.origin, chemin, statut: d.status,
        id: d.requestId, année: d.year, authentique: e.isTrusted });
    });
  }, options.id);

  await contexte.route("**/*", async route => {
    const req = route.request(), url = req.url();
    const écran = body => route.fulfill({ contentType: "text/html; charset=utf-8", body });
    try {
      assert.ok(!fuite(url) && !fuite(JSON.stringify(req.headers())));
      if (req.method() === "POST") {
        assert.ok(url === destination && !req.headers().referer);
        const e = événement(req.postData(), req.headers()["content-type"]);
        assert.ok(/^payload=%7B/.test(e.postData.contents) && Object.keys(e.parameters).length === 1);
        const { ticket, ...corps } = JSON.parse(e.parameter.payload);
        assert.ok(ticket === secrets.at(-1));
        assert.ok(canonique(corps) === sim.api.canonicalJson_(corps));
        assert.ok(await codeAdministratif(corps) === code && JSON.parse(code).digest === sim.api.webDigest_(corps));
        const sortie = sim.api.doPost(e);
        html = fixtures.checkedHtml(sim.api, sortie, !options.inerte);
        assert.ok(!fuite(html) && !html.includes("drive.google.com"));
        if (corps.action !== "prefill") assert.ok(!html.includes("@example.invalid"));
        essais.push({ e, corps, html });
        if (mode === "perte" || options.inerte) return écran("");
        return écran('<iframe src="' + relais + '"></iframe>');
      }
      assert.equal(req.method(), "GET");
      if (url === relais) {
        const cible = mode === "origine" ? voisine : origine;
        return écran((mode === "sœur" ? "<iframe></iframe>" : "") +
          '<iframe src="' + cible + '/"></iframe>');
      }
      if ([origine + "/", voisine + "/"].includes(url)) {
        const corps = essais.at(-1).corps;
        if (mode === "uuid") return écran(html.replace(corps.requestId, crypto.randomUUID()));
        if (mode === "année") return écran(html.replace('"year":"2027"', '"year":"2028"'));
        if (mode === "structure") return écran(html.replace('"ok":true', '"extra":1,"ok":true'));
        return écran(mode === "double" ? html + html : html);
      }
      if (url === site + "/favicon.ico") return route.fulfill({ status: 204 });
      assert.ok(url.startsWith(base));
      const nom = new URL(url).pathname.slice("/inscriptions/".length);
      assert.ok(/^(adhesion\.html|assets\/(js|css|logos)\/[\w.-]+|data\/[\w.-]+\.json)$/.test(nom));
      let body = await lire(nom);
      if (nom === "data/campagnes.json") {
        const campagnes = JSON.parse(body);
        assert.equal(campagnes["2027"].ouverte, false);
        campagnes["2027"].ouverte = true;
        return route.fulfill({ json: campagnes });
      }
      if (nom === "assets/js/transport.js") {
        // Double de configuration en mémoire, fonctions de transport inchangées.
        const config = { actif: true, origineFormulaire: site, destination,
          origineRéponse: origine, cheminFenêtre: [0, 0] };
        body = body.toString().replace(/const DEV = Object.freeze\(\{[^}]+\}\);/,
          "const DEV = Object.freeze(" + JSON.stringify(config) + ");");
        if (options.court) body = body.replace("45000", "1000");
      }
      const mime = { js: "text/javascript", css: "text/css", html: "text/html", json: "application/json" };
      return route.fulfill({ body, contentType: mime[nom.split(".").at(-1)] || "image/png" });
    } catch (err) {
      erreurs.push("Interception " + err.name + " " + err.stack?.match(/integration.test.mjs:\d+/)?.[0]);
      await route.abort().catch(() => {});
    }
  });
  await page.goto(formulaire + (options.token ? "#token=" + options.token : ""));
  assert.ok(page.url() === formulaire);
  async function transmettre(action, avant = () => {}) {
    await page.waitForSelector("#ticket");
    code = await page.inputValue("#codeAdmin");
    assert.equal(JSON.parse(code).action, action);
    assert.ok(!fuite(code) && !code.includes("@"));
    const ticket = délivrer(code);
    assert.ok(ticket && !secrets.includes(ticket));
    secrets.push(ticket);
    avant();
    await page.fill("#ticket", ticket).catch(() => { throw Error("Saisie du ticket simulé impossible"); });
    await page.click("#transmettre");
    assert.ok(!await page.inputValue("#ticket"));
    await page.waitForFunction(() => !document.querySelector("#status").textContent.startsWith("Transmission"));
    assert.deepEqual(erreurs, []);
    assert.ok(!fuite(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerText]))));
    return essais.at(-1);
  }
  async function vérifier(statut, motif) {
    const obs = await page.evaluate(() => window.observations.findLast(m => m.chemin));
    assert.deepEqual(obs, { origine, chemin: true, statut, id: essais.at(-1).corps.requestId,
      année: "2027", authentique: true });
    assert.match(await page.textContent("#status"), motif);
    assert.equal(await page.locator("iframe").count(), 0);
  }
  const journalSain = () => !secrets.slice(2).some(v => JSON.stringify(sim.props).includes(v));
  return { sim, page, délivrer, transmettre, vérifier, essais, fuite, journalSain, mode: v => { mode = v; } };
}

async function préparer(page, type = "premiere", pièces = false, valide = true) {
  const champs = { adresse: "Rue fictive & test + 5 %", cp: "00000", ville: "Crécy",
    telephone: "0000000000", email: "fictif+test@example.invalid" };
  if (type !== "lié") {
    Object.assign(champs, { nom: "EXEMPLE", prenom: "Zoë", date_naissance: "2000-01-01" });
    for (const v of [type, "Madame", "Route", "Non", "IND_ADU_PETIT", "Chèque"]) {
      await page.check('[value="' + v + '"]');
    }
    if (type === "renouvellement") champs.licence = "012345";
  }
  for (const [k, v] of Object.entries(champs)) await page.fill("#" + k, v);
  if (pièces) {
    await page.setInputFiles("#photo_identite", { name: "test.png", mimeType: "image/png",
      buffer: await lire("assets/logos/logo-crecyvelo-h52.png") });
    await page.waitForSelector("#photo");
    const pad = page.locator("#signaturePad");
    await pad.scrollIntoViewIfNeeded();
    const r = await pad.boundingBox();
    await page.mouse.move(r.x + 30, r.y + 30);
    await page.mouse.down();
    await page.mouse.move(r.x + 120, r.y + 70, { steps: 6 });
    await page.mouse.up();
  }
  assert.ok(!await page.isChecked("#sante_ack"));
  await page.check("#sante_ack");
  await page.click("#submitBtn");
  if (valide) await page.waitForSelector("#ticket");
}

function inscription(b, mails = 2) {
  const { sim, fuite } = b;
  assert.equal(sim.folders.get("2027").dossiers.length, 1);
  assert.equal(sim.registrations.length, 2); // en-tête puis ligne
  assert.equal(sim.props.DEV_ADHESION_COUNTER_2027, "1");
  const dossier = sim.folders.get("2027").dossiers[0];
  assert.ok(!fuite(JSON.stringify([dossier.files, sim.registrations, sim.pdf])));
  assert.ok(!JSON.stringify(sim.props).includes('"ticket"'));
  assert.ok(b.journalSain());
  fixtures.onlyTestMail(sim, mails);
  return JSON.parse(dossier.files[0].content);
}

test("première inscription, UTF-8, photo JPEG, signature PNG, réponse dupliquée", async t => {
  const b = await banc(t, { mode: "double" });
  await préparer(b.page, "premiere", true);
  const { e } = await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  await b.page.waitForFunction(() => window.observations.length === 2);
  const archive = inscription(b);
  assert.equal(archive.prenom, "Zoë");
  assert.ok(e.postData.contents.includes("%2B") && e.postData.contents.includes("%C3%AB"));
  assert.equal(archive.photo.mime, "image/jpeg");
  assert.equal(archive.signature.mime, "image/png");
  assert.equal(await b.page.locator("#confirmation:visible").count(), 1);
});

test("renouvellement manuel, panne du premier courriel sans perte de confirmation", async t => {
  const b = await banc(t);
  b.sim.settings.afterMail = () => { delete b.sim.settings.afterMail; throw Error("Gmail simulé"); };
  await préparer(b.page, "renouvellement");
  await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  assert.equal(inscription(b).licence, "012345");
  assert.match(await b.page.textContent("#notifications"), /à vérifier.*\n.*accepté/);
});

test("invitation réelle simulée, LFS, champs protégés, inscription liée et invalidation", async t => {
  const preuve = fixtures.renewalSimulation();
  preuve.cells[1][preuve.cells[0].indexOf("Adresse complète")] = "</script><script>top.alert(1)</script>";
  const { sim, token } = fixtures.sentInvitation(preuve);
  const b = await banc(t, { sim, token });
  const avant = sim.effects.length;
  const lecture = await b.transmettre("prefill");
  await b.vérifier("PREFILL_READY", /Formulaire/);
  assert.equal(sim.effects.length, avant);
  assert.ok(await b.page.isVisible("#gratuit"));
  assert.ok(!await b.page.isEditable("#nom"));
  assert.ok(!lecture.html.includes("</script><script>"));
  assert.ok((await b.page.inputValue("#adresse")).includes("</script>"));
  await préparer(b.page, "lié");
  const lié = await b.transmettre("registerLinked");
  await b.vérifier("REGISTERED", /enregistré/);
  assert.notEqual(lecture.corps.requestId, lié.corps.requestId);
  const archive = inscription(b, 3);
  assert.equal(archive.civilite, "Monsieur");
  assert.equal(archive.cotisation.code, "FREE_LIC_FIN_SAISON");
  assert.equal(archive.cotisation.montant, 0);
  assert.equal(archive.signature, null);
  const autre = await banc(t, { sim, token });
  await autre.transmettre("prefill");
  await autre.vérifier("INVALID_TOKEN", /inutilisable/);
  assert.ok(await autre.page.isHidden("#adhesionForm"));
});

for (const [statut, motif, panne] of [
  ["BUSY", /occupé/, s => { s.settings.locked = true; }],
  ["UNAVAILABLE", /indisponible/, s => { s.settings.wrongParent = s.props.DEV_SPREADSHEET_ID; }],
  ["REJECTED", /refusée/, s => {
    const id = s.props.DEV_TARIFS_FILE_ID_2027;
    const grille = JSON.parse(s.prices.get(id));
    grille.groupes[0].lignes[0].prix[1].montant += 1;
    s.prices.set(id, JSON.stringify(grille));
  }],
  ["REVIEW_REQUIRED", /incertain/, s => { s.settings.afterFolder = () => { throw Error("Drive simulé"); }; }]
]) {
  test(statut + " transmis par le backend", async t => {
    const b = await banc(t);
    await préparer(b.page);
    panne(b.sim);
    const { e } = await b.transmettre("register");
    await b.vérifier(statut, motif);
    assert.ok(await b.page.isHidden("#confirmation"));
    if (statut === "REVIEW_REQUIRED") {
      const n = b.sim.effects.length;
      assert.ok(fixtures.checkedHtml(b.sim.api, b.sim.api.doPost(e), true).includes(statut));
      assert.equal(b.sim.effects.length, n);
      assert.ok(await b.page.isHidden("#retry"));
    } else assert.deepEqual(b.sim.effects, []);
  });
}

test("REQUEST_CONFLICT pour un autre bulletin autorisé sous le même UUID", async t => {
  const b = await banc(t);
  await préparer(b.page);
  const { corps } = await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  const autre = await banc(t, { sim: b.sim, id: corps.requestId });
  await préparer(autre.page, "renouvellement");
  await autre.transmettre("register");
  await autre.vérifier("REQUEST_CONFLICT", /Conflit/);
  inscription(b);
});

test("confirmation perdue, message tardif, nouveau ticket et rejeu sans effet", async t => {
  const b = await banc(t, { mode: "perte", court: true });
  await préparer(b.page);
  const premier = await b.transmettre("register");
  await b.page.waitForSelector("#retry");
  assert.match(await b.page.textContent("#status"), /peut-être/);
  const effets = b.sim.effects.length;
  // Renvoyer le véritable HTML dans une fenêtre détachée de la tentative terminée.
  await b.page.evaluate(url => {
    const cadre = document.createElement("iframe");
    cadre.src = url;
    document.body.append(cadre);
  }, origine + "/");
  await b.page.waitForFunction(() => window.observations.length === 1);
  assert.ok(await b.page.isHidden("#confirmation"));
  await b.page.locator("iframe").evaluate(f => f.remove());
  b.mode("normal");
  await b.page.click("#retry");
  const second = await b.transmettre("register");
  await b.vérifier("REGISTERED", /déjà enregistrée/);
  assert.ok(JSON.stringify(premier.corps) === JSON.stringify(second.corps));
  assert.equal(b.sim.effects.length, effets);
  inscription(b);
});

for (const mode of ["uuid", "année", "structure", "origine", "sœur"]) {
  test("réponse ignorée sans fausse confirmation — " + mode, async t => {
    const b = await banc(t, { mode, court: true });
    await préparer(b.page);
    await b.transmettre("register");
    const observations = await b.page.evaluate(() => window.observations);
    assert.equal(observations.length, 1);
    assert.equal(observations[0].authentique, true);
    assert.equal(observations[0].chemin, mode !== "sœur");
    assert.equal(observations[0].origine, mode === "origine" ? voisine : origine);
    assert.ok(await b.page.isHidden("#confirmation"));
    assert.ok(await b.page.isVisible("#retry"));
    assert.match(await b.page.textContent("#status"), /peut-être/);
    inscription(b);
  });
}

function refusInerte(sim, e) {
  const avant = [sim.reads.length, sim.effects.length, sim.mails.length];
  const html = fixtures.checkedHtml(sim.api, sim.api.doPost(e), false);
  assert.ok(!html.includes("<script") && !html.includes("postMessage"));
  assert.deepEqual([sim.reads.length, sim.effects.length, sim.mails.length], avant);
}

test("opérateur, verrou DEV, tickets et canaux alternatifs avant toute lecture métier", async t => {
  const b = await banc(t, { inerte: true, court: true });
  const { sim } = b;
  await préparer(b.page);
  const code = await b.page.inputValue("#codeAdmin");
  assert.ok(!b.délivrer(code, ""));
  assert.ok(!b.délivrer(code, sim.props.DEV_TEST_EMAIL));
  const { e } = await b.transmettre("register", () => { sim.props.DEV_ENABLED = "false"; });
  assert.equal(sim.reads.length, 0);
  assert.equal(sim.effects.length, 0);
  assert.ok(await b.page.isHidden("#confirmation"));
  assert.ok(!b.délivrer(code));
  sim.props.DEV_ENABLED = "true";
  const type = e.postData.type;
  const p = JSON.parse(e.parameter.payload);
  const brut = json => événement(new URLSearchParams({ payload: json }).toString(), type);
  for (const delta of [{ ticket: "" }, { ticket: p.ticket.slice(0, -2) + "!" },
    { requestId: crypto.randomUUID() }, { year: "2028" },
    { bulletin: { ...p.bulletin, nom: "Autre" } },
    { action: "registerLinked", token: "A".repeat(43), bulletin: {
      ...p.bulletin, type_adhesion: "renouvellement", licence: "012345" } }]) {
    refusInerte(sim, brut(JSON.stringify({ ...p, ...delta })));
  }
  refusInerte(sim, brut(e.parameter.payload.replace('{"v":1', '{"v":1,"v":1')));
  refusInerte(sim, événement(e.parameter.payload, "application/json"));
  refusInerte(sim, événement(e.postData.contents + "&payload=x", type));
  const ancienne = sim.props.DEV_CAMPAIGNS;
  const registre = JSON.parse(ancienne);
  registre.campaigns["2027"].open = false;
  sim.props.DEV_CAMPAIGNS = JSON.stringify(registre);
  refusInerte(sim, e);
  sim.props.DEV_CAMPAIGNS = ancienne;
  sim.api.ticketTime_ = () => Number(p.ticket.split(".")[2]);
  refusInerte(sim, e);
});

test("preuve LFS modifiée entre consultation et inscription, gratuité refusée", async t => {
  const preuve = fixtures.sentInvitation();
  const b = await banc(t, { sim: preuve.sim, token: preuve.token });
  await b.transmettre("prefill");
  await b.vérifier("PREFILL_READY", /Formulaire/);
  assert.ok(await b.page.isVisible("#gratuit"));
  await préparer(b.page, "lié");
  preuve.cells[1][4] = "Non";
  const avant = preuve.sim.effects.length;
  await b.transmettre("registerLinked");
  await b.vérifier("REJECTED", /refusée/);
  assert.equal(preuve.sim.effects.length, avant);
});

// Non-régression des trois anomalies de la recette 10E.
test("A1 — deux demandes indépendantes pour la même licence", async t => {
  const a = await banc(t);
  await préparer(a.page, "renouvellement");
  const premier = await a.transmettre("register");
  await a.vérifier("REGISTERED", /enregistré/);
  const avant = [...a.sim.effects];
  const b = await banc(t, { sim: a.sim });
  await préparer(b.page, "renouvellement");
  const second = await b.transmettre("register");
  await b.vérifier("REVIEW_REQUIRED", /incertain/);
  assert.notEqual(premier.corps.requestId, second.corps.requestId);
  assert.ok(!second.html.includes(premier.corps.requestId) && !second.html.includes("CV77-2027-"));
  assert.ok(await b.page.isHidden("#confirmation") && await b.page.isHidden("#retry"));
  assert.deepEqual(a.sim.effects, avant);
  assert.equal(a.sim.pdf.length, 1);
  inscription(a, 2);
});

test("A2 — signature haute densité acceptée par le backend", async t => {
  const b = await banc(t, { ratio: 8 });
  await préparer(b.page, "premiere", true);
  const { corps } = await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  const png = Buffer.from(corps.bulletin.signature.dataUrl.split(",")[1], "base64");
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  assert.equal(w, 4096);
  assert.ok(h > 0 && h <= 4096 && w * h <= 8000000 && png.length <= 512 * 1024);
  inscription(b);
});

async function sansDemande(b) {
  assert.ok(await b.page.isHidden("#autorisation"));
  assert.equal(await b.page.inputValue("#codeAdmin"), "");
  assert.equal(await b.page.evaluate(() => sessionStorage.length), 0);
  assert.equal(b.essais.length, 0);
  assert.equal(b.sim.reads.length, 0);
  assert.equal(b.sim.effects.length, 0);
}

test("A3 — 513 unités refusées sans troncature, correction Unicode à 512 acceptée", async t => {
  const b = await banc(t);
  const limite = "É&+🚲" + "Z".repeat(507);
  const champ = b.page.locator("#nom_naissance");
  await champ.fill(limite + "X");
  await préparer(b.page, "premiere", false, false);
  assert.equal(await champ.inputValue(), limite + "X");
  assert.match(await champ.evaluate(c => c.validationMessage), /512/);
  await sansDemande(b);
  await champ.fill(limite);
  await b.page.click("#submitBtn");
  const { corps } = await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  assert.equal(corps.bulletin.nom_naissance, limite);
  assert.equal(inscription(b).nom_naissance, limite);
});

test("A2 — export trop volumineux bloqué avant UUID, tracé conservé et nouvel essai", async t => {
  const b = await banc(t);
  await b.page.evaluate(() => {
    document.querySelector("#signaturePad").toDataURL = () =>
      "data:image/png;base64," + btoa("x".repeat(512 * 1024 + 1));
  });
  await préparer(b.page, "premiere", true, false);
  assert.ok(await b.page.isVisible("#erreurSignature"));
  await sansDemande(b);
  await b.page.evaluate(() => { delete document.querySelector("#signaturePad").toDataURL; });
  await b.page.click("#submitBtn");
  await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  assert.equal(inscription(b).signature.mime, "image/png");
});

test("seconde notification incertaine, première conservée, aucun renvoi", async t => {
  const b = await banc(t);
  b.sim.settings.afterMail = () => {
    if (b.sim.mails.length === 2) throw Error("Interruption simulée");
  };
  await préparer(b.page);
  const { e } = await b.transmettre("register");
  await b.vérifier("REGISTERED", /enregistré/);
  assert.match(await b.page.textContent("#notifications"), /accepté.*\n.*à vérifier/);
  const avant = b.sim.effects.length;
  assert.ok(fixtures.checkedHtml(b.sim.api, b.sim.api.doPost(e), true).includes('"replayed":true'));
  assert.equal(b.sim.effects.length, avant);
  inscription(b);
});
