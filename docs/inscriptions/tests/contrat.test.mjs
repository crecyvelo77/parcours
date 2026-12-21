import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  campagne, validerTarifs, renouvellement, messageValide, réponseValide, GRATUIT, UUID
} from "../assets/js/contrat.js";
import { cadrage } from "../assets/js/pieces.js";
import { préparer, référence } from "../assets/js/demande.js";

const lire = async nom => JSON.parse(await readFile(new URL("../data/" + nom, import.meta.url), "utf8"));
const tarifs = await lire("tarifs-2027.json");
const year = "2027";
const requestId = crypto.randomUUID();
const attente = { year, requestId };
const succès = {
  ...attente, annee: year, type: "CV77_ADHESION_RESULT", ok: true, status: "REGISTERED",
  adhesionNumber: "CV77-2027-0001", replayed: false, emails: { member: "SENT", club: "UNKNOWN" }
};
const identité = {
  type_adhesion: "renouvellement", civilite: "Madame", nom: "Fictif", prenom: "Exemple",
  licence: "000012", date_naissance: "1990-01-01", pratique: ["Route", "Gravel"], vae: "Non"
};

test("campagnes livrées fermées, année future indépendante du calendrier", async () => {
  const config = await lire("campagnes.json");
  assert.ok(Object.values(config).every(c => c.ouverte === false));
  for (const an of ["2026", "2027", "2028", "0000", "27", "2027 "]) {
    assert.throws(() => campagne(config, an));
  }
  assert.throws(() => campagne({ 2031: { ouverte: "true" } }, "2031"));
  assert.equal(campagne({ 2031: { ouverte: true } }, "2031"), "./data/tarifs-2031.json");
  assert.equal(validerTarifs({ ...tarifs, annee: "2031" }, "2031").size, 13);
});

test("grille définitive 2027, 13 codes et montants", () => {
  const grille = validerTarifs(tarifs, year);
  assert.deepEqual(Object.fromEntries([...grille].map(([code, t]) => [code, t.montant])), {
    IND_ADU_MINI: 98, IND_ADU_PETIT: 100, IND_ADU_GRAND: 150,
    IND_JEUNE_MINI: 70.5, IND_JEUNE_PETIT: 72.5, IND_JEUNE_GRAND: 122.5,
    FAM_2_ADU_MINI: 82.5, FAM_2_ADU_PETIT: 84.5, FAM_2_ADU_GRAND: 134.5,
    FAM_M18_MINI: 18, FAM_M18_PETIT: 18, FAM_M18_GRAND: 68, EXT_IND: 41
  });
});

test("grilles incohérentes, codes dupliqués, gratuité et montants invalides refusés", () => {
  assert.throws(() => validerTarifs(tarifs, "2028"));
  for (const modification of [
    g => g.colonnes.pop(), g => { g.groupes = []; },
    (g, p) => p.pop(), (g, p) => p.fill(null),
    (g, p) => { p[0].code = p[1].code; }, (g, p) => { p[0].code = GRATUIT; },
    (g, p) => { p[0].libelle = ""; },
    ...[0, -1, "100", 3.141, NaN, Infinity].map(n => (g, p) => { p[0].montant = n; })
  ]) {
    const copie = structuredClone(tarifs);
    modification(copie, copie.groupes[0].lignes[0].prix);
    assert.throws(() => validerTarifs(copie, year));
  }
});

test("liste blanche du préremplissage, identité et gratuité strictes", () => {
  const champs = renouvellement({ ...identité, sante_ack: true, photo: {}, signature: {}, photo_url: "x" });
  for (const k of ["sante_ack", "photo", "signature", "photo_url", "reglement"]) assert.ok(!(k in champs));
  const reglement = "Licence fin de saison (gratuit)";
  const cotisation = { code: GRATUIT, montant: 0 };
  assert.equal(renouvellement({ ...identité, reglement, cotisation }).cotisation.montant, 0);
  for (const faux of [
    { licence: "123" }, { date_naissance: "1999-02-29" }, { pratique: "VTT" },
    { reglement }, { cotisation }, { reglement, cotisation: { ...cotisation, montant: "0" } },
    { reglement, cotisation: { code: "EXT_IND", montant: 0 } }
  ]) assert.throws(() => renouvellement({ ...identité, ...faux }));
});

test("postMessage exige fenêtre, origine exacte, action, identifiant, année et structure", () => {
  const origin = "https://127.0.0.1:8001";
  const source = {};
  const event = { origin, source, data: succès };
  assert.ok(messageValide(event, origin, source, attente));
  assert.ok(!messageValide(event, origin + ".invalid", source, attente));
  assert.ok(!messageValide(event, origin, {}, attente));
  assert.ok(!messageValide(event, "*", source, attente));
  for (const changement of [
    { year: 2027 }, { annee: "2026" }, { year: null }, { requestId: null },
    { requestId: crypto.randomUUID() }, { type: "CV77_PREFILL_RESULT" },
    { status: "PREFILL_READY" }, { ok: false }, { ok: 1 }, { replayed: "oui" },
    { adhesionNumber: "CV77-2028-0001" }, { adhesionNumber: "CV77-2027-01" },
    { emails: { member: "SENT", club: "DELIVERED" } }, { message: {} }
  ]) assert.ok(!réponseValide({ ...succès, ...changement }, attente));
  const consultation = { ...attente, action: "prefill" };
  const prêt = { ...attente, type: "CV77_PREFILL_RESULT", ok: true, status: "PREFILL_READY", fields: identité };
  assert.ok(réponseValide(prêt, consultation));
  assert.ok(!réponseValide(prêt, attente));
  assert.ok(!réponseValide(succès, consultation));
  assert.ok(!réponseValide({ ...prêt, ok: false, status: "INVALID_TOKEN" }, consultation));
});

test("recadrage centré paysage et portrait", () => {
  assert.deepEqual(cadrage(1200, 800), [289, 0, 622, 800]);
  assert.deepEqual(cadrage(700, 1200), [0, 150, 700, 900]);
});

function stockage() {
  const mémoire = new Map();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: k => mémoire.get(k) ?? null,
    setItem: (k, v) => mémoire.set(k, v)
  } });
  return mémoire;
}

test("double clic, délai dépassé, reprise octet pour octet, confirmation rejouée et rechargement", async () => {
  const mémoire = stockage();
  const envois = [];
  let interrompre;
  const bulletin = { year, photo: { dataUrl: "factice" }, token: "A".repeat(43) };
  const demande = préparer(bulletin, json => {
    envois.push(json);
    if (envois.length === 1) return new Promise((resolve, reject) => { interrompre = reject; });
    return { ...succès, requestId: JSON.parse(json).requestId, replayed: true };
  });
  const premier = demande.transmettre();
  assert.equal(await demande.transmettre(), undefined);
  interrompre(new Error());
  assert.equal((await premier).reprise, true);
  bulletin.photo.dataUrl = "modification";
  assert.ok((await demande.transmettre()).résultat.replayed);
  assert.equal(await demande.transmettre(), undefined);
  assert.equal(envois.length, 2);
  assert.ok(envois[0] === envois[1]);
  assert.ok(UUID.test(demande.requestId));
  assert.equal(référence(year), demande.requestId);
  assert.deepEqual([...mémoire.values()], [demande.requestId]);
  assert.throws(() => préparer(bulletin, () => {}));
});

test("statuts terminaux bloqués et tentatives manuelles plafonnées", async () => {
  for (const status of ["REJECTED", "REQUEST_CONFLICT", "REVIEW_REQUIRED", "INVALID_TOKEN", "BUSY", "UNAVAILABLE"]) {
    stockage();
    const demande = préparer({ year }, json => ({
      type: succès.type, year, requestId: JSON.parse(json).requestId, ok: false, status
    }));
    const max = ["BUSY", "UNAVAILABLE"].includes(status) ? 3 : 1;
    for (let i = 1; i <= max; i++) {
      const état = await demande.transmettre();
      assert.equal(état.résultat.status, status);
      assert.equal(état.reprise, i < max);
    }
    assert.equal(await demande.transmettre(), undefined);
  }
});
