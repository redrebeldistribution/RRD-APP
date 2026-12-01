/**
 * RRD – Rapport de fermeture — serveur Google Apps Script (rapports, corrections, annulations, prix, résumé du soir).
 * Red Rebel Distribution — usage interne, privé. Compte : redrebeldistribution.
 * Les appels arrivent de l'application RRD et du tableau de bord web par doPost (Mobile.gs).
 *  - Le mode station ne reçoit JAMAIS : prix, ventes attendues, cash attendu, écart, autres stations.
 *  - Un rapport envoyé n'est jamais modifié : les corrections vont dans l'onglet « Corrections ».
 * Propriétés du script : PRIVATE_SHEET_ID, PHOTOS_FOLDER_ID et DSR_PRIVATE_SHEET_ID (remplis par setup()).
 */

var TZ = 'America/Port-au-Prince';
var CUTOFF_HOUR = 4;              // avant 4 h, un rapport compte pour la veille
var MAX_RANGE_DAYS = 93;
var MAX_PHOTO_BYTES = 6 * 1024 * 1024;
var CURRENCY = 'dollars haïtiens';
var PRIVATE_NAME = 'RRD – Rapports de fermeture (privé)';

var SHEETS = {
  STATIONS: { name: 'Stations', headers: ['code', 'nom', 'actif', 'chat_instance', 'chat_id', 'lie_par', 'lie_le', 'note'] },
  PRIX: { name: 'Prix', headers: ['station', 'prix_par_gallon', 'date_effet', 'saisi_par_id', 'saisi_par', 'saisi_le', 'note'] },
  RAPPORTS: {
    name: 'Rapports', headers: ['ref', 'station', 'date_rapport', 'soumis_le', 'employe_id', 'employe', 'username',
      'opening_meter', 'closing_meter', 'gallons', 'starting_cash', 'counted_cash', 'bank_deposit', 'other_cash_in',
      'generator_fuel', 'withdrawals', 'other_expenses', 'other_expenses_detail', 'notes', 'photo_id', 'chat_instance', 'gas_received',
      'periode', 'annule_le', 'annule_par', 'annule_par_id', 'motif_annulation', 'employes_service',
      'transfers_paid', 'other_cash_in_detail']   // m1.57 : colonnes ajoutées à la fin (propriétaire, 30/11/2026)
  },
  CORR: { name: 'Corrections', headers: ['id', 'ref', 'champ', 'ancienne_valeur', 'nouvelle_valeur', 'motif', 'editeur_id', 'editeur', 'role', 'horodatage'] },
  JOURNAL: { name: 'Journal', headers: ['horodatage', 'telegram_id', 'nom', 'action', 'detail'] }
};

var STATIONS_INITIALES = [
  ['BRO', 'Brochette Propane'], ['A32', 'Red Rebel Arcachon 32'], ['DED', 'Red Rebel DED'],
  ['M83', 'Red Rebel Mahotière 83'], ['LEO', 'Gaz AKA Propane Léogâne'], ['DIQ', 'Red Rebel Diquini'], ['ESA', 'Esansyel']
];

/** Champs du formulaire employé. req = obligatoire ; money = montant en dollars haïtiens. */
var FIELDS = [
  { k: 'opening_meter', label: 'Compteur ouverture', req: true },
  { k: 'closing_meter', label: 'Compteur fermeture', req: true },
  { k: 'starting_cash', label: 'Solde initial', req: true, money: true },
  { k: 'counted_cash', label: 'Caisse comptée à la fermeture', req: true, money: true },
  { k: 'bank_deposit', label: 'Dépôt en banque', money: true },
  { k: 'other_cash_in', label: 'Autres entrées d\'argent', money: true },
  { k: 'generator_fuel', label: 'Carburant génératrice', money: true },
  { k: 'withdrawals', label: 'Prélèvements', money: true },
  { k: 'transfers_paid', label: 'Transferts payés', money: true },   // m1.57 : argent remis aux clients des transferts (sort de la caisse)
  { k: 'other_expenses', label: 'Autres dépenses', money: true },
  { k: 'gas_received', label: 'Gaz reçu aujourd\'hui (gal)' }
];
var TEXT_FIELDS = ['other_expenses_detail', 'other_cash_in_detail', 'notes', 'employes_service'];
var CORRIGEABLES = FIELDS.map(function (f) { return f.k; }).concat(TEXT_FIELDS);

/* ============================ Pages ============================ */

function doGet() {
  // Aucune page web ici : tout passe par l'application RRD (doPost dans Mobile.gs).
  return HtmlService.createHtmlOutput('<div style="font-family:sans-serif;padding:24px;font-size:18px;line-height:1.5">Cette page n\u2019est plus utilis\u00e9e.<br>' +
      'Ouvrez l\u2019application <b>RRD</b> ou <a href="https://app.redrebel.us" target="_top">app.redrebel.us</a>.</div>')
    .setTitle('RRD')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}


function ok_(data) { return { ok: true, data: data }; }
function UserError(message, code) { this.message = message; this.code = code; }


function prop_(k) { return String(PropertiesService.getScriptProperties().getProperty(k) || '').trim(); }


/* ============================ Feuille privée ============================ */

var cacheSS_ = null;
function ss_() {
  if (cacheSS_) return cacheSS_;
  var id = prop_('PRIVATE_SHEET_ID');
  if (!id) throw new UserError('Application pas encore configurée (lancer setup()).', 'CONFIG');
  cacheSS_ = SpreadsheetApp.openById(id);
  return cacheSS_;
}
function sh_(def) { return ss_().getSheetByName(def.name); }

function lire_(def) {
  var sh = sh_(def), n = sh.getLastRow();
  if (n < 2) return [];
  var v = sh.getRange(1, 1, n, sh.getLastColumn()).getValues();
  var h = v[0].map(String), out = [];
  for (var i = 1; i < v.length; i++) {
    var o = { _ligne: i + 1 };
    h.forEach(function (k, j) { o[k] = v[i][j]; });
    out.push(o);
  }
  return out;
}

/** Ajoute une ligne en respectant l'ordre réel des en-têtes de l'onglet. */
function ajouter_(def, obj) {
  rapEffOublier_(def);
  var sh = sh_(def);
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  sh.appendRow(h.map(function (k) { return obj[k] === undefined ? '' : obj[k]; }));
  return sh.getLastRow();
}

function majCellule_(def, ligne, champ, valeur) {
  rapEffOublier_(def);
  var sh = sh_(def);
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  var j = h.indexOf(champ);
  if (j < 0) throw new Error('Colonne absente : ' + champ);
  sh.getRange(ligne, j + 1).setValue(valeur);
}

function journal_(ctx, action, detail) {
  try { ajouter_(SHEETS.JOURNAL, { horodatage: maintenant_(), telegram_id: ctx.id,   /* colonne historique de l'onglet Journal : garde l'identifiant de l'appareil */ nom: ctx.nom, action: action, detail: detail }); } catch (e) { }
}

/* ============================ Dates, nombres ============================ */

function maintenant_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }

function iso(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var s = String(v || '').trim(), m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return s;
}

/** Date du rapport : heure d'Haïti ; avant 4 h, c'est encore la journée d'hier. */
function dateRapport(now) {
  now = now || new Date();
  var h = Number(Utilities.formatDate(now, TZ, 'H'));
  var d = h < CUTOFF_HOUR ? new Date(now.getTime() - 24 * 3600 * 1000) : now;
  return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

function num(v) {
  if (v === null || v === undefined || v === '') return 0;
  var n = Number(String(v).replace(/[\s ,]/g, '').replace(/^\$/, ''));
  return isNaN(n) ? NaN : n;
}

function arrondi(n) { return Math.round(n * 100) / 100; }

/* ============================ Rôles ============================ */

function estVrai_(v) { return v === true || String(v).toUpperCase() === 'TRUE' || String(v).toLowerCase() === 'oui'; }
function exiger_(ctx, roles) { if (roles.indexOf(ctx.role) < 0) throw new UserError('Accès réservé.', 'FORBIDDEN'); }

/* ============================ Stations ============================ */

function stations_() { return lire_(SHEETS.STATIONS); }


/**
 * Rapports encore possibles aujourd'hui pour une station (le 2e rapport est facultatif) :
 *  - aucun rapport : '' (journée, une seule équipe) ou 'AM' (équipe du matin, une équipe du soir suivra) ;
 *  - matin envoyé : 'PM' ; soir seul envoyé : 'AM' ; journée ou matin + soir envoyés : rien.
 * Les rapports annulés ne comptent pas.
 */
function periodesPossibles(rapportsDuJour) {
  var p = rapportsDuJour.map(function (r) { return String(r.periode || ''); });
  if (p.indexOf('') >= 0) return [];
  var am = p.indexOf('AM') >= 0, pm = p.indexOf('PM') >= 0;
  if (am && pm) return [];
  if (am) return ['PM'];
  if (pm) return ['AM'];
  return ['', 'AM'];
}

/** Noms déjà saisis dans « Employé(s) de service » pour cette station (suggestions), du plus fréquent au moins fréquent. */
function nomsConnus_(code) {
  var n = {};
  rapportsEffectifs_().forEach(function (r) {
    if (String(r.station) !== code || estAnnule(r)) return;
    decouperNoms(r.employes_service).forEach(function (x) { n[x] = (n[x] || 0) + 1; });
  });
  return Object.keys(n).sort(function (a, b) { return n[b] - n[a] || (a < b ? -1 : 1); }).slice(0, 20);
}

/** "rose, Jean-Paul ;  rose" → ["Rose", "Jean-Paul"] (sans doublons, majuscule initiale). */
function decouperNoms(v) {
  var vus = {}, out = [];
  String(v || '').split(/[,;\/\n]|\s+et\s+/i).forEach(function (x) {
    x = x.trim().replace(/\s+/g, ' ');
    if (!x) return;
    x = x.split(' ').map(function (w) { return w ? w.charAt(0).toUpperCase() + w.slice(1) : w; }).join(' ');
    var k = x.toLowerCase();
    if (!vus[k]) { vus[k] = 1; out.push(x); }
  });
  return out;
}

var LIBELLE_PERIODE = { '': 'Journée', AM: 'Équipe du matin', PM: 'Équipe du soir' };
var ORDRE_PERIODE = { '': 1, AM: 0, PM: 2 };

function estAnnule(r) { return String(r.annule_le || '').trim() !== ''; }

/* m1.56 (préparer 40 stations, 30/11/2026) : les rapports corrigés sont lus UNE fois par demande (au lieu de 3 à 10 fois) et
 * les corrections sont rangées par réf. (plus de recherche dans toute la liste pour chaque rapport). Toute écriture dans
 * « Rapports » ou « Corrections » par ajouter_ / majCellule_ vide cette mémoire : la suite de la demande relit la feuille. */
var RAP_EFF_MEMO_ = null;
function rapEffOublier_(def) { if (!def || def === SHEETS.RAPPORTS || def === SHEETS.CORR) RAP_EFF_MEMO_ = null; }
function rapportsEffectifs_() {
  if (RAP_EFF_MEMO_) return RAP_EFF_MEMO_.slice();
  var parRef = {};
  lire_(SHEETS.CORR).forEach(function (x) { var k = String(x.ref); (parRef[k] = parRef[k] || []).push(x); });
  RAP_EFF_MEMO_ = lire_(SHEETS.RAPPORTS).filter(function (r) { return !tstAvant_(r.station, r.soumis_le); }).map(function (r) {   // m1.45 : TST repart de zéro (Mobile.gs)
    return appliquerCorrections(r, parRef[String(r.ref)] || []);
  });
  return RAP_EFF_MEMO_.slice();
}

function appliquerCorrections(r, corrections) {
  var o = {};
  Object.keys(r).forEach(function (k) { o[k] = r[k]; });
  o._corrections = corrections.length;
  corrections.forEach(function (c) { o[c.champ] = c.nouvelle_valeur; });
  if (corrections.length) o.gallons = arrondi(num(o.closing_meter) - num(o.opening_meter));
  return o;
}

/** Rapports valides (non annulés) d'une station pour une date, matin avant soir. */
function rapportsDuJour_(code, date) {
  return rapportsEffectifs_().filter(function (r) { return String(r.station) === code && iso(r.date_rapport) === date && !estAnnule(r); })
    .sort(function (a, b) { return ORDRE_PERIODE[String(a.periode || '')] - ORDRE_PERIODE[String(b.periode || '')]; });
}

/** Ce que l'employé a le droit de revoir : ses propres chiffres, rien de calculé avec le prix. */
function recuEmploye_(r) {
  var per = String(r.periode || '');
  var o = { ref: r.ref, date: iso(r.date_rapport), periode: per, periode_libelle: LIBELLE_PERIODE[per] || per,
    soumis_le: String(r.soumis_le), employe: r.employe, gallons: arrondi(num(r.closing_meter) - num(r.opening_meter)) };
  FIELDS.forEach(function (f) { o[f.k] = r[f.k] === '' ? '' : num(r[f.k]); });
  o.other_expenses_detail = String(r.other_expenses_detail || '');
  o.other_cash_in_detail = String(r.other_cash_in_detail || '');
  o.notes = String(r.notes || '');
  o.employes_service = String(r.employes_service || '');
  return o;
}


/* ============================ Envoi du rapport ============================ */

/** Valide le formulaire. Retourne { valeurs, erreurs }. Montants en dollars haïtiens. */
function validerRapport(p) {
  var v = {}, err = [];
  FIELDS.forEach(function (f) {
    var raw = p[f.k];
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      if (f.req) err.push(f.label + ' : obligatoire.');
      v[f.k] = f.k === 'gas_received' ? '' : 0;
      return;
    }
    var n = num(raw);
    if (isNaN(n)) { err.push(f.label + ' : nombre invalide.'); return; }
    if (n < 0) { err.push(f.label + ' : ne peut pas être négatif.'); return; }
    v[f.k] = arrondi(n);
  });
  TEXT_FIELDS.forEach(function (k) { v[k] = String(p[k] || '').trim().slice(0, 500); });
  if (!err.length) {
    if (v.closing_meter < v.opening_meter) err.push('Le compteur de fermeture doit être plus grand ou égal au compteur d\'ouverture.');
    if (v.closing_meter - v.opening_meter > 5000) err.push('Plus de 5 000 gallons vendus : vérifiez les compteurs.');
    if (v.other_expenses > 0 && !v.other_expenses_detail) err.push('Autres dépenses : écrivez le détail.');
    // m1.57 : l'explication n'est exigée que des applications qui ont la case (un rapport en attente d'une ancienne version passe quand même)
    if (v.other_cash_in > 0 && !v.other_cash_in_detail && p.other_cash_in_detail !== undefined) err.push('Autres entrées d\'argent : écrivez d\'où vient l\'argent.');
  }
  v.gallons = err.length ? 0 : arrondi(v.closing_meter - v.opening_meter);
  return { valeurs: v, erreurs: err };
}

function refAleatoire(code, date) {
  var L = 'ABCDEFGHJKLMNPQRSTUVWXYZ', s = '';
  for (var i = 0; i < 4; i++) s += L.charAt(Math.floor(Math.random() * L.length));
  return code + '-' + date.replace(/-/g, '') + '-' + s;
}


function enregistrerPhoto_(dataUrl, ref) {
  var m = String(dataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) throw new UserError('Photo invalide (JPEG ou PNG).');
  var bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > MAX_PHOTO_BYTES) throw new UserError('Photo trop lourde (6 Mo maximum).');
  var dossier = DriveApp.getFolderById(prop_('PHOTOS_FOLDER_ID'));
  var ext = m[1] === 'image/png' ? 'png' : (m[1] === 'image/webp' ? 'webp' : 'jpg');
  return dossier.createFile(Utilities.newBlob(bytes, m[1], ref + '.' + ext)).getId();
}

/* ============================ Calculs direction ============================ */

function prixPour(prixRows, station, date) {
  var best = null;
  prixRows.forEach(function (p) {
    if (String(p.station) !== station) return;
    var d = iso(p.date_effet);
    if (d > date) return;
    if (!best || d > best.date || (d === best.date && String(p.saisi_le) >= String(best.saisi_le))) best = { date: d, prix: num(p.prix_par_gallon), saisi_le: String(p.saisi_le) };
  });
  return best;
}

/** Ventes attendues, caisse attendue et écart (dollars haïtiens). Réservé direction/comptabilité. */
function calculsDirection(r, prix) {
  var g = arrondi(num(r.closing_meter) - num(r.opening_meter));
  var ventes = prix ? arrondi(g * prix.prix) : null;
  var sorties = num(r.bank_deposit) + num(r.generator_fuel) + num(r.withdrawals) + num(r.transfers_paid) + num(r.other_expenses);
  var attendu = prix ? arrondi(num(r.starting_cash) + ventes + num(r.other_cash_in) - sorties) : null;
  return {
    gallons: g, prix: prix ? prix.prix : null, prix_date: prix ? prix.date : null,
    ventes_attendues: ventes, caisse_attendue: attendu,
    ecart: attendu === null ? null : arrondi(num(r.counted_cash) - attendu)
  };
}

function vueDirection_(r, prixRows) {
  var o = recuEmploye_(r);
  o.station = String(r.station);
  o.photo = !!r.photo_id;
  o.corrections = r._corrections || 0;
  o.annule = estAnnule(r);
  if (o.annule) { o.annule_le = String(r.annule_le); o.annule_par = String(r.annule_par || ''); o.motif_annulation = String(r.motif_annulation || ''); }
  var c = calculsDirection(r, prixPour(prixRows, String(r.station), iso(r.date_rapport)));
  Object.keys(c).forEach(function (k) { o[k] = c[k]; });
  return o;
}

/* ============================ Tableau de bord ============================ */

function listeRapports_(ctx, p) {
  exiger_(ctx, ['management', 'accounting']);
  var du = iso(p.du || dateRapport()), au = iso(p.au || du);
  if (au < du) throw new UserError('Dates inversées.');
  if ((new Date(au) - new Date(du)) / 86400000 > MAX_RANGE_DAYS) throw new UserError('Période trop longue (93 jours maximum).');
  var prix = lire_(SHEETS.PRIX);
  return rapportsEffectifs_().filter(function (r) {
    var d = iso(r.date_rapport);
    return d >= du && d <= au && (!p.station || String(r.station) === p.station);
  }).sort(function (a, b) {
    var da = iso(a.date_rapport), db = iso(b.date_rapport);
    if (da !== db) return da < db ? 1 : -1;
    if (String(a.station) !== String(b.station)) return String(a.station) < String(b.station) ? -1 : 1;
    return ORDRE_PERIODE[String(a.periode || '')] - ORDRE_PERIODE[String(b.periode || '')];
  }).map(function (r) { return vueDirection_(r, prix); });
}

function detailRapport_(ctx, p) {
  exiger_(ctx, ['management', 'accounting']);
  var r = rapportsEffectifs_().filter(function (x) { return String(x.ref) === String(p.ref); })[0];
  if (!r) throw new UserError('Rapport introuvable.');
  var o = vueDirection_(r, lire_(SHEETS.PRIX));
  o.historique = lire_(SHEETS.CORR).filter(function (c) { return String(c.ref) === String(p.ref); })
    .map(function (c) { return { champ: c.champ, ancienne: c.ancienne_valeur, nouvelle: c.nouvelle_valeur, motif: c.motif, editeur: c.editeur, role: c.role, horodatage: String(c.horodatage) }; });
  if (r.photo_id) {
    try {
      var f = DriveApp.getFileById(String(r.photo_id)), b = f.getBlob();
      o.photo_url = f.getUrl();
      if (b.getBytes().length <= 3 * 1024 * 1024) o.photo_data = 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
    } catch (e) { o.photo_erreur = 'Photo introuvable dans Drive.'; }
  }
  return o;
}

/** Correction en 2 temps : sans confirmer → aperçu ; confirmer:true → enregistrée (jamais dans la ligne d'origine). */
function corriger_(ctx, p) {
  exiger_(ctx, ['management', 'accounting']);
  if (CORRIGEABLES.indexOf(p.champ) < 0) throw new UserError('Ce champ ne peut pas être corrigé.');
  var motif = String(p.motif || '').trim();
  if (motif.length < 5) throw new UserError('Le motif est obligatoire (au moins 5 caractères).');
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var r = rapportsEffectifs_().filter(function (x) { return String(x.ref) === String(p.ref); })[0];
    if (!r) throw new UserError('Rapport introuvable.');
    if (estAnnule(r)) throw new UserError('Ce rapport est annulé : il ne peut plus être corrigé.');
    var nouvelle;
    if (TEXT_FIELDS.indexOf(p.champ) >= 0) nouvelle = String(p.nouvelle_valeur || '').trim().slice(0, 500);
    else {
      nouvelle = num(p.nouvelle_valeur);
      if (String(p.nouvelle_valeur).trim() === '' || isNaN(nouvelle) || nouvelle < 0) throw new UserError('Nouvelle valeur invalide.');
      nouvelle = arrondi(nouvelle);
    }
    var ancienne = r[p.champ] === undefined ? '' : r[p.champ];
    if (String(ancienne) === String(nouvelle)) throw new UserError('La nouvelle valeur est identique.');
    var apres = {}; Object.keys(r).forEach(function (k) { apres[k] = r[k]; }); apres[p.champ] = nouvelle;
    var chk = validerRapport(apres);
    if (chk.erreurs.length) throw new UserError('Après correction : ' + chk.erreurs.join(' '));
    var prix = lire_(SHEETS.PRIX);
    var avantC = vueDirection_(r, prix), apresC = vueDirection_(apres, prix);
    var apercu = { ref: r.ref, champ: p.champ, ancienne: ancienne, nouvelle: nouvelle, motif: motif,
      ecart_avant: avantC.ecart, ecart_apres: apresC.ecart, caisse_attendue_apres: apresC.caisse_attendue };
    if (!p.confirmer) return { apercu: apercu };
    var id = 'C' + Utilities.formatDate(new Date(), TZ, 'yyyyMMddHHmmss') + Math.floor(Math.random() * 1000);
    ajouter_(SHEETS.CORR, { id: id, ref: r.ref, champ: p.champ, ancienne_valeur: ancienne, nouvelle_valeur: nouvelle, motif: motif,
      editeur_id: ctx.id, editeur: ctx.nom, role: ctx.role, horodatage: maintenant_() });
    journal_(ctx, 'correction', r.ref + ' ' + p.champ + ' ' + ancienne + ' → ' + nouvelle);
    return { enregistre: id, rapport: detailRapport_(ctx, { ref: r.ref }) };
  } finally { lock.releaseLock(); }
}

/**
 * Annuler un rapport envoyé par erreur (direction ou comptabilité), en 2 temps comme une correction.
 * La ligne n'est jamais supprimée : elle est marquée annulée (date, auteur, motif) et ne compte plus.
 * La station peut alors renvoyer son rapport depuis l'application.
 */
function annuler_(ctx, p) {
  exiger_(ctx, ['management', 'accounting']);
  var motif = String(p.motif || '').trim();
  if (motif.length < 5) throw new UserError('Le motif est obligatoire (au moins 5 caractères).');
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var r = rapportsEffectifs_().filter(function (x) { return String(x.ref) === String(p.ref); })[0];
    if (!r) throw new UserError('Rapport introuvable.');
    if (estAnnule(r)) throw new UserError('Ce rapport est déjà annulé.');
    var st = stations_().filter(function (s) { return String(s.code) === String(r.station); })[0] || {};
    var per = String(r.periode || '');
    var apercu = { ref: r.ref, station: st.nom || r.station, date: iso(r.date_rapport), periode_libelle: LIBELLE_PERIODE[per] || per, employe: r.employe, motif: motif };
    if (!p.confirmer) return { apercu: apercu };
    var quand = maintenant_();
    majCellule_(SHEETS.RAPPORTS, r._ligne, 'annule_le', quand);
    majCellule_(SHEETS.RAPPORTS, r._ligne, 'annule_par', ctx.nom + ' (' + ctx.role + ')');
    majCellule_(SHEETS.RAPPORTS, r._ligne, 'annule_par_id', ctx.id);
    majCellule_(SHEETS.RAPPORTS, r._ligne, 'motif_annulation', motif);
    journal_(ctx, 'annulation', r.ref + ' : ' + motif);
    return { annule: r.ref, rapport: detailRapport_(ctx, { ref: r.ref }) };
  } finally { lock.releaseLock(); }
}

function resumeJour_(ctx, p) {
  exiger_(ctx, ['management', 'accounting']);
  return construireResume_(iso(p.date || dateRapport()));
}

function construireResume_(date) {
  var prix = lire_(SHEETS.PRIX);
  var rap = rapportsEffectifs_().filter(function (r) { return iso(r.date_rapport) === date && !estAnnule(r); });
  var lignes = stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) {
    var rs = rap.filter(function (x) { return String(x.station) === String(s.code); })
      .sort(function (a, b) { return ORDRE_PERIODE[String(a.periode || '')] - ORDRE_PERIODE[String(b.periode || '')]; });
    if (!rs.length) return { code: s.code, nom: s.nom, manquant: true };
    var l = { code: s.code, nom: s.nom, refs: [], gallons: 0, ventes_attendues: 0, ecart: 0, caisse_comptee: 0, prix: null, equipes: [] };
    rs.forEach(function (r) {
      var v = vueDirection_(r, prix);
      l.refs.push(r.ref); l.gallons += v.gallons; l.prix = v.prix;
      l.ventes_attendues = (l.ventes_attendues === null || v.ventes_attendues === null) ? null : l.ventes_attendues + v.ventes_attendues;
      l.ecart = (l.ecart === null || v.ecart === null) ? null : l.ecart + v.ecart;
      l.caisse_comptee = num(r.counted_cash);
      if (r.periode) l.equipes.push(String(r.periode));
    });
    l.ref = l.refs.join(', ');
    l.gallons = arrondi(l.gallons);
    if (l.ventes_attendues !== null) l.ventes_attendues = arrondi(l.ventes_attendues);
    if (l.ecart !== null) l.ecart = arrondi(l.ecart);
    if (rs.every(function (r) { return r.periode; }) && rs.length < 2) {
      l.partiel = rs[0].periode === 'AM' ? 'matin seulement' : 'soir seulement';
    }
    return l;
  });
  var tot = { gallons: 0, ventes: 0, ecart: 0, manquants: 0, partiels: 0 };
  lignes.forEach(function (l) {
    if (l.manquant) { tot.manquants++; return; }
    if (l.partiel) tot.partiels++;
    tot.gallons += l.gallons; tot.ventes += l.ventes_attendues || 0; tot.ecart += l.ecart || 0;
  });
  tot.gallons = arrondi(tot.gallons); tot.ventes = arrondi(tot.ventes); tot.ecart = arrondi(tot.ecart);
  return { date: date, lignes: lignes, totaux: tot };
}

function texteResume(res) {
  var f = function (n) { return n === null || n === undefined ? '—' : Number(n).toLocaleString('fr-FR'); };
  var t = ['📋 Rapports de fermeture — ' + res.date.split('-').reverse().join('/'), 'Montants en HTD.', ''];
  res.lignes.forEach(function (l) {
    if (l.manquant) t.push('❌ ' + l.nom + ' : rapport manquant');
    else t.push((l.ecart === null || l.partiel ? '⚠️ ' : Math.abs(l.ecart) < 1 ? '✅ ' : '⚠️ ') + l.nom + (l.partiel ? ' (' + l.partiel + ')' : '') + ' : ' + f(l.gallons) + ' gal, ventes ' + f(l.ventes_attendues) +
      ', écart ' + (l.ecart === null ? 'prix manquant' : f(l.ecart)));
  });
  t.push('', 'Total : ' + f(res.totaux.gallons) + ' gal, ventes ' + f(res.totaux.ventes) + ', écart ' + f(res.totaux.ecart) + ', manquants ' + res.totaux.manquants +
    (res.totaux.partiels ? ', incomplets ' + res.totaux.partiels : ''));
  return t.join('\n');
}


/* ============================ Prix ============================ */

function listePrix_(ctx) {
  exiger_(ctx, ['management', 'accounting']);
  var today = dateRapport(), prix = lire_(SHEETS.PRIX);
  return {
    actuels: stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) {
      var p = prixPour(prix, String(s.code), today);
      return { code: s.code, nom: s.nom, prix: p ? p.prix : null, depuis: p ? p.date : null };
    }),
    historique: prix.map(function (p) { return { station: p.station, prix: num(p.prix_par_gallon), date_effet: iso(p.date_effet), saisi_par: p.saisi_par, saisi_le: String(p.saisi_le), note: p.note }; })
      .sort(function (a, b) { return a.date_effet < b.date_effet ? 1 : -1; }),
    peutModifier: ctx.role === 'management'
  };
}

function ajouterPrix_(ctx, p) {
  exiger_(ctx, ['management']);
  var st = stations_().filter(function (s) { return String(s.code) === String(p.station); })[0];
  if (!st) throw new UserError('Station inconnue.');
  var prix = num(p.prix);
  if (isNaN(prix) || prix <= 0 || prix > 10000) throw new UserError('Prix invalide (en HTD par gallon).');
  var d = iso(p.date_effet);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new UserError('Date d\'effet invalide.');
  ajouter_(SHEETS.PRIX, { station: st.code, prix_par_gallon: arrondi(prix), date_effet: d, saisi_par_id: ctx.id, saisi_par: ctx.nom, saisi_le: maintenant_(), note: String(p.note || '').slice(0, 200) });
  journal_(ctx, 'prix', st.code + ' ' + prix + ' dès ' + d);
  return listePrix_(ctx);
}

/* ============================ Accès ============================ */


/* ============================ Installation ============================ */

function setup() {
  var props = PropertiesService.getScriptProperties();
  var ss;
  if (props.getProperty('PRIVATE_SHEET_ID')) ss = SpreadsheetApp.openById(props.getProperty('PRIVATE_SHEET_ID'));
  else {
    ss = SpreadsheetApp.create(nomReseau_(PRIVATE_NAME));
    props.setProperty('PRIVATE_SHEET_ID', ss.getId());
  }
  props.setProperty('DSR_PRIVATE_SHEET_ID', ss.getId());   // utilisé par SyncDSR.gs
  Object.keys(SHEETS).forEach(function (k) {
    var def = SHEETS[k], sh = ss.getSheetByName(def.name);
    if (!sh) { sh = ss.insertSheet(def.name); sh.appendRow(def.headers); sh.setFrozenRows(1); }
    else {   // ajoute les colonnes manquantes à droite, sans rien effacer
      var h = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
      def.headers.forEach(function (c) { if (h.indexOf(c) < 0) { sh.getRange(1, sh.getLastColumn() + 1).setValue(c); h.push(c); } });
    }
    sh.getRange('A:Z').setNumberFormat('@');   // texte brut : pas de conversion automatique des dates/IDs
  });
  var def0 = ss.getSheetByName('Feuille 1') || ss.getSheetByName('Sheet1');
  if (def0 && ss.getSheets().length > 1) ss.deleteSheet(def0);
  cacheSS_ = ss;
  if (lire_(SHEETS.STATIONS).length === 0) {
    (reseau_().stations || STATIONS_INITIALES).forEach(function (s) { ajouter_(SHEETS.STATIONS, { code: s[0], nom: s[1], actif: 'TRUE' }); });   // m1.58 : stations du réseau de ce projet
  }
  if (!props.getProperty('PHOTOS_FOLDER_ID')) {
    var f = DriveApp.createFolder(nomReseau_('RRD – Rapports de fermeture – Photos (privé)'));
    props.setProperty('PHOTOS_FOLDER_ID', f.getId());
  }
  Logger.log('Feuille privée : ' + ss.getUrl());
  verifierConfiguration();
}

function etatConfiguration_() {
  var p = PropertiesService.getScriptProperties();
  var c = [];
  var add = function (ok, t) { c.push({ ok: !!ok, texte: t }); };
  add(p.getProperty('PRIVATE_SHEET_ID'), 'Feuille privée créée (setup)');
  add(p.getProperty('PHOTOS_FOLDER_ID'), 'Dossier photos créé (setup)');
  try {
    var st = lire_(SHEETS.STATIONS).filter(function (s) { return estVrai_(s.actif); });
    var prix = lire_(SHEETS.PRIX), today = dateRapport();
    st.forEach(function (s) {
      add(prixPour(prix, String(s.code), today), 'Prix en vigueur : ' + s.nom);
    });
  } catch (e) { add(false, 'Lecture de la feuille privée'); }
  var trig = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'synchroniserDSR'; });
  if (liensRrd_()) add(trig, 'Envoi vers Daily Station Reports installé (installerSyncDSR)');
  return c;
}

function verifierConfiguration() {
  var c = etatConfiguration_();
  c.forEach(function (x) { Logger.log((x.ok ? '✅ ' : '❌ ') + x.texte); });
  return c;
}

/** Résumé quotidien automatique au propriétaire, à l'heure donnée (heure d'Haïti). Facultatif. */
function installerResumeQuotidien(heure) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'envoyerResumeAuto') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('envoyerResumeAuto').timeBased().atHour(Number(heure) || 20).everyDays(1).inTimezone(TZ).create();
}
/**
 * Résumé du jour par courriel.
 * Ce projet n'a pas le droit d'envoyer du courrier : le texte est écrit dans l'onglet « Résumés courriel » de la feuille
 * privée, puis le projet des transferts (qui a déjà Gmail) envoie ce qui est en attente aux adresses des alertes.
 */
/** Photos horaires, manomètre et bordereaux du jour, ajoutés au résumé du soir (texte fait par resumeApp_ dans Mobile.gs). */
function resumePhotos_(date) {
  try { return resumeApp_(date); } catch (e) { return ''; }
}
var ONGLET_RESUMES = 'Résumés courriel';
var URL_TRANSFERTS = 'https://script.google.com/macros/s/AKfycbxQJsKJU5BYSmCJ8tMYKjljZP4VxNKPSzAWPWjB15Z5VVORWCOU91S7PiJLNIh9jrUH/exec';
function envoyerResumeAuto() {
  var res = construireResume_(dateRapport());
  var sh = ss_().getSheetByName(ONGLET_RESUMES);
  if (!sh) {
    sh = ss_().insertSheet(ONGLET_RESUMES);
    sh.appendRow(['date_rapport', 'prepare_le', 'texte', 'envoye_le', 'destinataires']);
  }
  sh.appendRow([res.date.split('-').reverse().join('/'), Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'), texteResume(res) + resumePhotos_(res.date), '', '']);
  SpreadsheetApp.flush();
  if (!liensRrd_()) return;   // m1.58 : seul RRD passe par le projet des transferts de RRD
  var r = UrlFetchApp.fetch(URL_TRANSFERTS, { method: 'post', contentType: 'text/plain', payload: JSON.stringify({ action: 'resumeCourriel' }), muteHttpExceptions: true });
  Logger.log('Résumé du ' + res.date + ' : ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 200));
}
