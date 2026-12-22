// Chrome éphémère, hors ligne. Toutes les ressources sont servies en mémoire.
// Les origines de boucle locale ci-dessous n'existent que dans le navigateur de test.
import { test, before, after } from "node:test";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { UUID } from "../assets/js/contrat.js";

const { chromium } = createRequire(import.meta.url)("playwright");
const site = "https://127.0.0.1:8431";
const serveur = "https://fictif-script.googleusercontent.com";
const destination = "https://script.google.com/macros/s/TEST_LOCAL/exec";
const relais = "https://relais.invalid/";
const racine = site + "/club/inscriptions/";
const secretFictif = "Z".repeat(43);
const lien = "?annee=2027#token=" + secretFictif;
const charger = nom => readFile(new URL("../" + nom, import.meta.url));
const identité = {
  type_adhesion: "renouvellement", civilite: "Madame", nom: "Exemple", prenom: "Test",
  date_naissance: "1990-01-02", licence: "000123", adresse: "Test", cp: "00000",
  ville: "Fictive", telephone: "0000000000", email: "test@example.invalid",
  pratique: ["Route", "Gravel"], vae: "Oui"
};
const succès = {
  ok: true, status: "REGISTERED", adhesionNumber: "CV77-2027-0003", replayed: true,
  emails: { member: "SENT", club: "UNKNOWN" }
};

let navigateur;
before(async () => {
  navigateur = await chromium.launch({
    channel: process.env.CV77_CHROME || "chrome",
    headless: true,
    args: ["--disable-background-networking", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND"]
  });
});
after(async () => { await navigateur?.close(); });

async function autoriser(page) {
  await page.waitForSelector("#ticket");
  const code = JSON.parse(await page.inputValue("#codeAdmin"));
  assert.deepEqual(Object.keys(code).sort(), ["action", "digest", "requestId", "v", "year"]);
  assert.equal(code.v, 1);
  assert.match(code.digest, /^[A-Za-z0-9_-]{43}$/);
  await page.evaluate(() => {
    const t = Math.floor(Date.now() / 1000);
    const mac = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      .replaceAll("+", "-").replaceAll("/", "_").slice(0, 43);
    document.querySelector("#ticket").value = ["v1", t, t + 600, mac].join(".");
  });
  await page.click("#transmettre");
  assert.equal(await page.inputValue("#ticket"), "");
  assert.equal(await page.inputValue("#codeAdmin"), "");
  return code;
}

async function ouvrir(t, url, options = {}) {
  const contexte = await navigateur.newContext({ offline: true, serviceWorkers: "block" });
  t.after(() => contexte.close());
  const page = await contexte.newPage();
  page.setDefaultTimeout(4000);
  const erreurs = [];
  const envois = [];
  const lectures = [];
  page.on("pageerror", () => erreurs.push("Erreur JavaScript"));
  page.on("console", m => {
    if (m.text().includes(secretFictif) || /v1\.\d+\.\d+\./.test(m.text())) erreurs.push("Secret journalisé");
  });

  let script;
  await contexte.route("**/*", async route => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.url().includes(secretFictif) || /v1\.\d+\.\d+\./.test(req.url())) erreurs.push("Secret transmis par URL");
    if (req.url() === destination && req.method() === "POST") {
      const données = new URLSearchParams(req.postData());
      if (données.size !== 1 || !données.has("payload")) erreurs.push("POST inattendu");
      const json = données.get("payload");
      const demande = JSON.parse(json);
      if (!demande.ticket || demande.v !== 1) erreurs.push("Autorisation absente");
      delete demande.ticket;
      envois.push(JSON.stringify(demande));
      const consultation = demande.action === "prefill";
      const résultat = consultation
        ? options.consultation ?? { ok: true, status: "PREFILL_READY", fields: identité }
        : options.réponse?.(envois.length) ?? succès;
      const message = {
        type: consultation ? "CV77_PREFILL_RESULT" : "CV77_ADHESION_RESULT",
        requestId: demande.requestId, year: demande.year, annee: demande.year, ...résultat
      };
      const contenu = JSON.stringify(message).replaceAll("<", "\\u003c");
      script = résultat.silence ? "" : "top.postMessage(" + contenu + ", '" + site + "')";
      return route.fulfill({ contentType: "text/html", body: '<iframe src="' + relais + '"></iframe>' });
    }
    if (req.url() === relais) {
      const cible = options.voisine ? "https://autre.googleusercontent.com" : serveur;
      const vide = options.sœur ? "<iframe></iframe>" : "";
      return route.fulfill({ contentType: "text/html", body: vide + '<iframe src="' + cible + '/"></iframe>' });
    }
    if ([serveur, "https://autre.googleusercontent.com"].includes(u.origin)) {
      return route.fulfill({ contentType: "text/html", body: "<script>" + script + "</script>" });
    }
    const nom = u.pathname.slice(new URL(racine).pathname.length);
    if (!req.url().startsWith(racine) || req.method() !== "GET" ||
        !/^(adhesion\.html|assets\/(js|css|logos)\/[\w.-]+|data\/[\w.-]+\.json)$/.test(nom)) {
      if (u.pathname !== "/favicon.ico") erreurs.push("Requête inattendue bloquée");
      return route.abort();
    }
    lectures.push(nom);
    if (nom === "data/campagnes.json" && !options.fermées) {
      return route.fulfill({ json: { 2027: { ouverte: true }, 2032: { ouverte: true } } });
    }
    if (nom === "data/tarifs-2032.json") {
      const grille = JSON.parse(await charger("data/tarifs-2027.json"));
      if (!options.mauvaiseAnnée) grille.annee = "2032";
      return route.fulfill({ json: grille });
    }
    let body = await charger(nom);
    if (nom === "assets/js/transport.js" && !options.verrouillé) {
      body = body.toString()
        .replace("actif: false", "actif: true")
        .replace("origineFormulaire: null", "origineFormulaire: '" + site + "'")
        .replace("destination: null", "destination: '" + (options.destination ?? destination) + "'")
        .replace("origineRéponse: null", "origineRéponse: '" + serveur + "'")
        .replace("cheminFenêtre: null", "cheminFenêtre: [0,0]");
      if (options.court) body = body.replace("45000", "500");
    }
    if (nom === "assets/js/adhesion.js" && options.court) {
      body = body.toString().replace("5000 * tentatives", "20 * tentatives");
    }
    const types = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json" };
    const type = types[nom.split(".").at(-1)];
    return route.fulfill({ body, contentType: type ? type + "; charset=utf-8" : "image/png" });
  });
  t.after(() => assert.deepEqual(erreurs, []));
  await page.goto(racine + "adhesion.html" + url);
  await page.waitForFunction(() => !document.getElementById("status").textContent.startsWith("Vérification"));
  assert.ok(!page.url().includes("#") && !page.url().includes(secretFictif));
  if (url === lien && !options.manuel && await page.isVisible("#autorisation")) {
    assert.equal(envois.length, 0);
    await autoriser(page);
    await page.waitForFunction(() => !document.querySelector("#status").textContent.startsWith("Transmission"));
  }
  return { page, envois, lectures };
}

test("campagnes et DEV verrouillés, URL strictes et sans fuite", async t => {
  for (const [url, options, texte] of [
    [lien, { fermées: true }, /fermée/],
    [lien, { verrouillé: true }, /verrouillée/],
    ["?annee=2032", { mauvaiseAnnée: true }, /incohérents/],
    ["?annee=2033", {}, /inconnue/],
    ...["", "?annee=abcd", "?annee=2027&annee=2027", "?annee=2027&reglement=free",
      "?annee=2027#token=abc", lien + "&token=abc", "?annee=2027&token=abc"]
      .map(v => [v, {}, /indisponible/])
  ]) {
    const { page, envois } = await ouvrir(t, url, options);
    assert.match(await page.textContent("#status"), texte);
    assert.ok(await page.isHidden("form"));
    assert.equal(envois.length, 0);
  }
});

test("campagne future, première adhésion sans jeton, validation volontaire et impression", async t => {
  const { page, envois, lectures } = await ouvrir(t, "?annee=2032", {
    réponse: () => ({ ...succès, adhesionNumber: "CV77-2032-0001", emails: { club: "SENT", member: "NOT_SENT" } })
  });
  assert.ok(lectures.includes("data/tarifs-2032.json"));
  assert.equal(await page.locator('[name="cotisation_choice"]').count(), 13);
  for (const champ of ["nom", "prenom", "date_naissance", "adresse", "cp", "ville", "telephone", "email"]) {
    await page.fill("#" + champ, identité[champ]);
  }
  for (const valeur of ["premiere", "Madame", "Route", "Non", "IND_ADU_PETIT", "Chèque"]) {
    await page.check('[value="' + valeur + '"]');
  }
  await page.selectOption("#pays_naissance", "Etranger");
  await page.fill("#pays_naissance_detail", "Belgique");
  await page.click("#submitBtn");
  assert.equal(envois.length, 0);
  await page.check("#sante_ack");
  const pdf = await page.pdf({ preferCSSPageSize: true });
  assert.ok(pdf.length > 5000);
  assert.ok(/\/MediaBox\s*\[0 0 59[45]\.?\d* 84[12]\.?\d*\]/.test(pdf.toString("latin1")));
  await page.click("#submitBtn");
  await autoriser(page);
  await page.waitForSelector("#confirmation");
  const bulletin = JSON.parse(envois[0]);
  assert.equal(bulletin.year, "2032");
  assert.equal(bulletin.bulletin.cotisation.montant, 100);
  assert.equal(bulletin.action, "register");
  assert.ok(!("token" in bulletin));
  assert.match(await page.textContent("#notifications"), /non commencé/);
});

test("jeton, identité verrouillée, contact corrigeable, gratuité validée, double clic et relecture", async t => {
  const fields = { ...identité, reglement: "Licence fin de saison (gratuit)",
    cotisation: { code: "FREE_LIC_FIN_SAISON", montant: 0 } };
  const { page, envois } = await ouvrir(t, lien, {
    consultation: { status: "PREFILL_READY", ok: true, fields }
  });
  assert.ok(await page.isHidden("#confirmation"));
  assert.ok(await page.isVisible("#gratuit"));
  assert.ok(!await page.isChecked("#sante_ack"));
  assert.ok(!await page.isEditable("#nom"));
  assert.ok(await page.isHidden("#photo"));
  await page.fill("#email", "corrige@example.invalid");
  await page.check("#sante_ack");
  await page.evaluate(() => {
    const bouton = document.getElementById("submitBtn");
    bouton.click();
    bouton.click();
  });
  await autoriser(page);
  await page.waitForSelector("#confirmation");
  assert.equal(envois.length, 2);
  const [consultation, bulletin] = envois.map(v => JSON.parse(v));
  assert.deepEqual(Object.keys(consultation).sort(), ["action", "requestId", "token", "v", "year"]);
  assert.ok(consultation.token === secretFictif && bulletin.token === secretFictif);
  assert.ok(UUID.test(consultation.requestId) && UUID.test(bulletin.requestId));
  assert.notEqual(consultation.requestId, bulletin.requestId);
  assert.equal(bulletin.action, "registerLinked");
  assert.equal(consultation.action, "prefill");
  assert.ok(!("photo" in bulletin.bulletin));
  assert.equal(bulletin.bulletin.signature, null);
  assert.equal(bulletin.bulletin.email, "corrige@example.invalid");
  assert.equal(bulletin.bulletin.cotisation.montant, 0);
  assert.match(await page.textContent("#confirmation"), /CV77-2027-0003/);
  assert.match(await page.textContent("#notifications"), /accepté.*\n.*à vérifier/);
  assert.ok(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 1));
  await page.reload();
  await page.waitForSelector("#reference");
  assert.ok(await page.isHidden("form"));
  assert.equal(envois.length, 2);
});

test("lien invalide sans repli sur une inscription ordinaire", async t => {
  const { page, envois } = await ouvrir(t, lien, { consultation: { ok: false, status: "INVALID_TOKEN" } });
  assert.ok(await page.isHidden("#adhesionForm"));
  assert.match(await page.textContent("#status"), /club/);
  assert.equal(await page.inputValue("#nom"), "");
  assert.equal(envois.length, 1);
});

async function payer(page) {
  await page.check('[value="IND_ADU_PETIT"]');
  await page.check('[value="Virement"]');
  await page.check("#sante_ack");
}

test("signature conservée au redimensionnement, effacée au reset, photo bloquante et recadrée", async t => {
  const { page, envois } = await ouvrir(t, lien);
  await payer(page);
  const pad = page.locator("#signaturePad");
  await pad.scrollIntoViewIfNeeded();
  const r = await pad.boundingBox();
  await page.mouse.move(r.x + 30, r.y + 30);
  await page.mouse.down();
  await page.mouse.move(r.x + 120, r.y + 70, { steps: 6 });
  await page.mouse.up();
  const encre = () => pad.evaluate(c =>
    c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v > 0));
  assert.ok(await encre());
  await page.setViewportSize({ width: 390, height: 810 });
  await page.waitForFunction(() => document.getElementById("signaturePad").width < 380);
  assert.ok(await encre());
  await page.click("#resetBtn");
  assert.ok(!await encre());
  assert.ok(!await page.isChecked("#sante_ack"));
  assert.equal(await page.inputValue("#nom"), identité.nom);
  await payer(page);
  await page.evaluate(() => {
    const lire = window.createImageBitmap;
    window.createImageBitmap = f => new Promise(resolve => {
      window.finPhoto = () => resolve(lire.call(window, f));
    });
  });
  const image = { name: "test.png", mimeType: "image/png", buffer: await charger("assets/logos/logo-crecyvelo-h52.png") };
  await page.setInputFiles("#photo_identite", image);
  assert.ok(await page.isDisabled("#submitBtn"));
  await page.evaluate(() => document.getElementById("adhesionForm").requestSubmit());
  assert.equal(envois.length, 1);
  await page.click("#clearPhoto");
  await page.evaluate(() => window.finPhoto());
  assert.ok(await page.isHidden("#photo"));
  await page.setInputFiles("#photo_identite", image);
  await page.evaluate(() => window.finPhoto());
  await page.waitForSelector("#photo");
  assert.deepEqual(await page.locator("#photo").evaluate(img => [img.naturalWidth, img.naturalHeight]), [413, 531]);
  await page.click("#submitBtn");
  await autoriser(page);
  await page.waitForSelector("#confirmation");
  const bulletin = JSON.parse(envois[1]);
  assert.equal(bulletin.bulletin.photo.mime, "image/jpeg");
  assert.equal(bulletin.bulletin.signature, null);
});

test("silence après POST, reprise identique sans préremplissage, refus et blocage après rechargement", async t => {
  const { page, envois } = await ouvrir(t, lien, {
    court: true,
    réponse: n => n === 2 ? { silence: true } : { ok: false, status: "REJECTED" }
  });
  await payer(page);
  await page.click("#submitBtn");
  await autoriser(page);
  await page.waitForSelector("#retry");
  assert.ok(await page.isHidden("#confirmation"));
  assert.equal(envois.length, 2);
  await page.click("#retry");
  await autoriser(page);
  await page.waitForFunction(() => document.getElementById("status").textContent.includes("refusée"));
  assert.ok(envois.length === 3 && envois[1] === envois[2]);
  assert.equal(await page.locator("#status b").count(), 0);
  assert.match(await page.textContent("#status"), /précédente/);
  await page.reload();
  await page.waitForSelector("#reference");
  assert.ok(await page.isHidden("#adhesionForm"));
  assert.ok((await page.textContent("#reference")).includes(JSON.parse(envois[1]).requestId));
  assert.equal(envois.length, 3);
});

test("renouvellement manuel, licence requise, signature PNG, BUSY puis REGISTERED", async t => {
  const { page, envois } = await ouvrir(t, "?annee=2027", {
    court: true,
    réponse: n => n === 1 ? { ok: false, status: "BUSY" } : { ...succès, replayed: false }
  });
  for (const nom of ["nom", "prenom", "date_naissance", "adresse", "cp", "ville", "telephone", "email"]) {
    await page.fill("#" + nom, identité[nom]);
  }
  for (const valeur of ["renouvellement", "Madame", "Route", "Gravel", "Non"]) {
    await page.check('[value="' + valeur + '"]');
  }
  await payer(page);
  for (const licence of ["", "123"]) {
    await page.fill("#licence", licence);
    await page.click("#submitBtn");
    assert.equal(envois.length, 0);
  }
  await page.fill("#licence", identité.licence);
  const pad = page.locator("#signaturePad");
  await pad.scrollIntoViewIfNeeded();
  const r = await pad.boundingBox();
  await page.mouse.move(r.x + 30, r.y + 30);
  await page.mouse.down();
  await page.mouse.move(r.x + 120, r.y + 70, { steps: 6 });
  await page.mouse.up();
  await page.click("#submitBtn");
  await autoriser(page);
  await page.waitForSelector("#retry");
  assert.ok(await page.isHidden("#confirmation"));
  await page.click("#retry");
  await autoriser(page);
  await page.waitForSelector("#confirmation");
  assert.ok(envois.length === 2 && envois[0] === envois[1]);
  const bulletin = JSON.parse(envois[1]);
  assert.ok(!("token" in bulletin));
  assert.ok(bulletin.bulletin.signature.dataUrl.startsWith("data:image/png;base64,"));
  assert.deepEqual(bulletin.bulletin.pratique, ["Route", "Gravel"]);
});

test("iframe chargée et messages non corrélés ne confirment rien", async t => {
  const { page, envois } = await ouvrir(t, lien, { réponse: () => ({ silence: true }) });
  await payer(page);
  await page.click("#submitBtn");
  await autoriser(page);
  await page.waitForSelector("iframe", { state: "attached" });
  await page.waitForFunction(() => window.frames.length === 1);
  const id = (await page.textContent("#reference")).split(" / ")[1];
  await page.evaluate(({ origine, message }) => {
    const source = window.frames[0];
    for (const [origin, émetteur, data] of [
      [origine, window, message],
      [location.origin, source, message],
      [origine, source, { ...message, year: "2032" }],
      [origine, source, { ...message, requestId: crypto.randomUUID() }],
      [origine, source, { ...message, ok: false }],
      [origine, source, { ...message, adhesionNumber: "CV77-2032-0003" }]
    ]) window.dispatchEvent(new MessageEvent("message", { origin, source: émetteur, data }));
  }, { origine: serveur, message: { ...succès, type: "CV77_ADHESION_RESULT", year: "2027", annee: "2027", requestId: id } });
  assert.ok(await page.isHidden("#confirmation"));
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(envois.length, 2);
});

test("lien révoqué à l'inscription, conflit et contrôle manuel interdisent toute reprise", async t => {
  for (const status of ["INVALID_TOKEN", "REQUEST_CONFLICT", "REVIEW_REQUIRED"]) {
    const { page, envois } = await ouvrir(t, lien, { réponse: () => ({ status, ok: false }) });
    await payer(page);
    await page.click("#submitBtn");
    await autoriser(page);
    await page.waitForFunction(() => document.getElementById("status").textContent.includes("club"));
    assert.ok(await page.isHidden("#confirmation"));
    assert.ok(await page.isHidden("#retry"));
    assert.ok(await page.isVisible("#reference"));
    assert.equal(await page.locator("#adhesionForm").count(), 0);
    assert.equal(envois.length, 2);
  }
});

test("ticket expiré, renouvellement volontaire et annulation avant envoi", async t => {
  const { page, envois } = await ouvrir(t, lien, { manuel: true });
  const code = await page.inputValue("#codeAdmin");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async texte => { window.copie = texte; } }
  }));
  await page.click("#copier");
  assert.equal(await page.evaluate(() => window.copie), code);
  assert.ok(!code.includes(secretFictif));
  await page.fill("#ticket", ["v1", 1, 601, "A".repeat(43)].join("."));
  await page.click("#transmettre");
  assert.match(await page.textContent("#aideTicket"), /expiré/);
  assert.equal(await page.inputValue("#codeAdmin"), code);
  assert.equal(envois.length, 0);
  await autoriser(page);
  await payer(page);
  await page.click("#submitBtn");
  await page.waitForSelector("#ticket");
  await page.fill("#ticket", "privé");
  await page.click("#annuler");
  assert.equal(await page.inputValue("#ticket"), "");
  assert.equal(await page.inputValue("#codeAdmin"), "");
  assert.ok(await page.evaluate(() => !sessionStorage.length && !localStorage.length));
  assert.equal(envois.length, 1);
});

test("origine voisine, fenêtre sœur et champ parasite ignorés jusqu’au délai", async t => {
  for (const cas of [{ voisine: true }, { sœur: true },
    { consultation: { ok: true, status: "PREFILL_READY", fields: { ...identité, signature: null } } }]) {
    const { page } = await ouvrir(t, lien, { court: true, ...cas });
    assert.ok(await page.isHidden("#adhesionForm"));
    assert.match(await page.textContent("#status"), /indisponible/);
    assert.equal(await page.locator("iframe").count(), 0);
  }
});

test("destination non qualifiée refusée avant le POST", async t => {
  for (const cible of [destination + "?x", destination.replace("/exec", "/dev"), "https://site.invalid/exec"]) {
    const { page, envois } = await ouvrir(t, lien, { destination: cible });
    assert.match(await page.textContent("#status"), /verrouillée/);
    assert.equal(envois.length, 0);
  }
});

test("reprise incertaine avec ticket renouvelé, même code et nouvelle fenêtre", async t => {
  const { page, envois } = await ouvrir(t, lien, {
    court: true, réponse: n => n === 2 ? { silence: true } : succès
  });
  await payer(page);
  await page.click("#submitBtn");
  await page.evaluate(() => {
    const soumettre = HTMLFormElement.prototype.submit;
    window.cibles = [];
    HTMLFormElement.prototype.submit = function () {
      window.cibles.push(this.target);
      soumettre.call(this);
    };
  });
  const code = await autoriser(page);
  await page.waitForFunction(() => {
    if (!window.length || !window.frames[0].length || !window.frames[0].frames[0].length) return false;
    window.ancienne = window.frames[0].frames[0].frames[0];
    return true;
  });
  await page.waitForSelector("#retry");
  assert.equal(await page.locator("iframe").count(), 0);
  await page.click("#retry");
  await page.waitForSelector("#ticket");
  await page.evaluate(({ origin, data }) => {
    window.dispatchEvent(new MessageEvent("message", { origin, source: window.ancienne, data }));
  }, { origin: serveur, data: { ...succès, type: "CV77_ADHESION_RESULT", year: code.year,
    annee: code.year, requestId: code.requestId } });
  assert.ok(await page.isHidden("#confirmation"));
  assert.equal(envois.length, 2);
  assert.deepEqual(await autoriser(page), code);
  await page.waitForSelector("#confirmation");
  assert.equal(await page.evaluate(() => new Set(window.cibles).size), 2);
  assert.ok(envois[1] === envois[2]);
  assert.ok(await page.evaluate(id => !localStorage.length && sessionStorage.length === 1 &&
    sessionStorage.getItem(sessionStorage.key(0)) === id, code.requestId));
});

test("A3 — champs texte, téléphone et courriel refusés localement puis corrigés", async t => {
  const { page, envois } = await ouvrir(t, "?annee=2027");
  await page.waitForSelector("#adhesionForm");
  for (const nom of ["nom", "prenom", "nom_naissance", "commune_naissance", "departement_naissance",
    "adresse", "cp", "ville", "telephone", "pays_naissance_detail"]) {
    if (nom === "pays_naissance_detail") await page.selectOption("#pays_naissance", "Etranger");
    const champ = page.locator("#" + nom);
    const limite = "É".repeat(512);
    await champ.fill(limite + "A");
    await champ.blur();
    assert.equal(await champ.inputValue(), limite + "A");
    assert.match(await champ.evaluate(c => c.validationMessage), /512/);
    await champ.fill(limite);
    assert.ok(await champ.evaluate(c => c.checkValidity()));
  }
  await page.fill("#ville", "Ville\u0085Test");
  assert.ok(await page.locator("#ville").evaluate(c => c.validity.customError));
  await page.fill("#email", "test@local");
  assert.ok(await page.locator("#email").evaluate(c => c.validity.customError));
  await page.fill("#email", "test+valide@example.invalid");
  assert.ok(await page.locator("#email").evaluate(c => c.checkValidity()));
  assert.equal(await page.inputValue("#codeAdmin"), "");
  assert.equal(envois.length, 0);
});
