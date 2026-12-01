/**
 * RRD – Rapport de fermeture › envoi vers « Daily Station Reports »
 * Fichier à ajouter dans le MÊME projet Apps Script que Code.gs (Fichier › + › Script › « SyncDSR »).
 *
 * Ce que fait ce fichier (décisions du propriétaire, 8/11/2026) :
 *  - Chaque rapport de la Mini App (onglet privé « Rapports ») est copié UNE fois dans
 *    RRD Station Activity Log › Daily Station Reports, avec les mêmes colonnes (A–X).
 *  - Les montants sont saisis en dollars haïtiens ; la feuille DSR est en HTG → × 5.
 *  - Le prix (onglet « Prix ») est saisi en dollars haïtiens, par station et date d'effet.
 *  - Clé anti-doublon : date + station. S'il existe déjà une ligne pour ce jour et cette
 *    station (ex. écrite par la surveillance horaire à partir de la photo), RIEN n'est écrit :
 *    le conflit va dans l'Issues Log (Medium, soirée) et le propriétaire choisit.
 *  - Une correction confirmée dans la Mini App met à jour la ligne DSR et ajoute dans la
 *    colonne N « CORRIGÉ le … par … : champ ancien → nouveau, motif ». L'historique complet
 *    reste dans l'onglet privé « Corrections ».
 *  - Rien n'est jamais supprimé. Les colonnes O (si non fournie), P, Q, R, S, T ne sont pas touchées.
 *
 * Tous les noms de ce fichier commencent par DSR_ ou dsr pour ne pas entrer en conflit avec Code.gs.
 */

var DSR_ACTIVITY_LOG_ID = '1m__plbPUBIIQ0DTUE55-Ks0vx68mNH3i2-UZDZNBEv4';
var DSR_TAB = 'Daily Station Reports';
var DSR_ISSUES_TAB = 'Issues Log';
var DSR_PRIVATE_NAME = 'RRD – Rapports de fermeture (privé)';
var DSR_SYNC_TAB = 'Sync DSR';
var DSR_ARCHIVE_TAB = 'Archive DSR';
var DSR_PRESENCE_TAB = 'Présence employés';   // onglet de l'Activity Log : qui a travaillé où et quand (toutes les stations sur l'app)
var DSR_PRESENCE_HEADERS = ['Date', 'Station', 'Période', 'Employé(s) de service', 'Nb employés', 'Envoyé par (Telegram)', 'Envoyé le (heure d\'Haïti)', 'Réf. Mini App', 'Statut', 'Source'];
var DSR_TZ = 'America/Port-au-Prince';
var DSR_FACTEUR_HTG = 5;   // 1 dollar haïtien = 5 HTG

/** Stations envoyées vers DSR. Pilote : Brochette seulement. Ajouter les codes au déploiement. */
var DSR_STATIONS_ACTIVES = ['BRO', 'A32', 'DED', 'M83', 'LEO', 'DIQ', 'ESA'];

/** Stations ajoutées le 26/11/2026 (Telegram fermé, tout passe par l'application) : seuls leurs rapports datés à partir de cette date
 *  vont vers DSR ; les jours d'avant restent tels qu'ils sont dans DSR (lignes faites d'après les pages du cahier). */
var DSR_DEBUT = { A32: '2026-11-26', DED: '2026-11-26', M83: '2026-11-26', LEO: '2026-11-26', DIQ: '2026-11-26', ESA: '2026-11-26' };

/** Code station de la Mini App → nom exact dans la colonne B de Daily Station Reports. */
var DSR_NOMS = {
  BRO: 'Brochette Propane',
  A32: 'Red Rebel Arcachon 32',
  DED: 'Red Rebel DED',
  M83: 'Red Rebel Mahotière 83',
  LEO: 'Gaz AKA Propane Léogâne',
  DIQ: 'Red Rebel Diquini',
  ESA: 'Esansyel'
};

var DSR_SYNC_HEADERS = ['ref', 'station', 'date_rapport', 'statut', 'corrections_appliquees', 'maj_le', 'detail'];
// statut : OK | CONFLIT | GARDÉ_EXISTANT | REMPLACÉ | LIGNE_INTROUVABLE | SANS_PRIX | ANNULÉ (jamais écrit) | ANNULÉ_EN_DSR (écrit puis annulé, en attente du renvoi) | ANNULÉ_REMPLACÉ

/* ======================== Fonctions pures (testées) ======================== */

function dsrNum(v) {
  if (v === null || v === undefined || v === '') return 0;
  var n = Number(String(v).replace(/[\s,]/g, ''));
  return isNaN(n) ? 0 : n;
}

function dsrIsoDate(v) {
  if (v instanceof Date) {
    if (typeof Utilities !== 'undefined') return Utilities.formatDate(v, DSR_TZ, 'yyyy-MM-dd');
    return v.toISOString().slice(0, 10);
  }
  var s = String(v || '').trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);   // jj/mm/aaaa
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return s;
}

/** Prix (dollars haïtiens) en vigueur pour une station à une date : dernière date_effet ≤ date. */
function dsrPrixPour(prixRows, station, dateIso) {
  var best = null;
  prixRows.forEach(function (p) {
    if (String(p.station) !== station) return;
    var d = dsrIsoDate(p.date_effet);
    if (d > dateIso) return;
    if (!best || d > best.date || (d === best.date && String(p.saisi_le) >= String(best.saisi_le))) {
      best = { date: d, prix: dsrNum(p.prix_par_gallon), saisi_le: p.saisi_le };
    }
  });
  return best;
}

/** Applique les corrections (dans l'ordre) à une copie du rapport. */
function dsrAppliquerCorrections(rapport, corrections) {
  var r = {};
  Object.keys(rapport).forEach(function (k) { r[k] = rapport[k]; });
  corrections.forEach(function (c) { if (c.champ in r || c.champ === 'gas_received') r[c.champ] = c.nouvelle_valeur; });
  return r;
}

/** Calculs en dollars haïtiens puis conversion HTG. */
function dsrCalculs(r, prixHT) {
  var ouv = dsrNum(r.opening_meter), fer = dsrNum(r.closing_meter);
  var gallons = fer - ouv;
  var depart = dsrNum(r.starting_cash), compte = dsrNum(r.counted_cash);
  var depot = dsrNum(r.bank_deposit), autresEntrees = dsrNum(r.other_cash_in);
  var carburant = dsrNum(r.generator_fuel), prelev = dsrNum(r.withdrawals), autresDep = dsrNum(r.other_expenses);
  var transPayes = dsrNum(r.transfers_paid);   // m1.57 : argent remis aux clients des transferts
  // Argent encaissé pour les ventes = ce qui est sorti de la caisse + ce qui reste − ce qui y était − autres entrées
  var ventesCashHT = compte - depart + depot + prelev + transPayes + carburant + autresDep - autresEntrees;
  var k = DSR_FACTEUR_HTG;
  var prixHTG = prixHT * k;
  var totalHTG = Math.round(gallons * prixHTG * 100) / 100;
  var cashHTG = Math.round(ventesCashHT * k * 100) / 100;
  return {
    gallons: gallons, prixHTG: prixHTG,
    cashHTG: cashHTG,
    ouvHTG: depart * k, ferHTG: compte * k,
    depensesHTG: (carburant + autresDep) * k,
    transfertsHTG: (depot + prelev + transPayes) * k,
    totalHTG: totalHTG,
    ecartHTG: Math.round((totalHTG - cashHTG) * 100) / 100,  // > 0 : manque ou vente à crédit
    carburant: carburant, autresDep: autresDep, depot: depot, prelev: prelev, transPayes: transPayes, autresEntrees: autresEntrees
  };
}

function dsrCategories(r, c) {
  var dep = [], tr = [];
  if (c.carburant) dep.push('Generator gas');
  if (c.autresDep) dep.push('Other' + (r.other_expenses_detail ? ': ' + String(r.other_expenses_detail) : ''));
  if (c.depot) tr.push('Bank deposit (Unibank)');
  if (c.prelev) tr.push('Withdrawal (Prélèvement)');
  if (c.transPayes) tr.push('Transfer payouts');
  return { depenses: dep.join('; '), transferts: tr.join('; ') };
}

/** Période d'un rapport ou d'une ligne DSR : 'AM', 'PM' ou '' (journée). */
function dsrPeriode(v) {
  var t = String(v || '').trim().toUpperCase();
  if (t.indexOf('AM') === 0 || t.indexOf('MATIN') === 0) return 'AM';
  if (t.indexOf('PM') === 0 || t.indexOf('SOIR') === 0) return 'PM';
  return '';
}

function dsrNote(r, c, prix, ligneRapports, photoUrl) {
  var per = dsrPeriode(r.periode);
  var p = [
    'Source: Mini App "Rapport de fermeture", ref ' + r.ref + ', private sheet "' + DSR_PRIVATE_NAME + '" › Rapports row ' + ligneRapports +
      ', submitted ' + (r.soumis_le instanceof Date ? dsrIsoDate(r.soumis_le) : String(r.soumis_le || '')) + ' by ' + String(r.employe || '?') + '.',
    'Amounts entered in Haitian dollars, ×5 = HTG. Unit price ' + prix.prix + ' Haitian-$ (=' + c.prixHTG + ' HTG, Prix effective ' + prix.date + ').',
    'Meter ' + dsrNum(r.opening_meter) + ' → ' + dsrNum(r.closing_meter) + ' (' + c.gallons + ' gal). Units×price ' + c.totalHTG +
      ' HTG vs cash accounted ' + c.cashHTG + ' HTG → difference ' + c.ecartHTG + ' HTG.'
  ];
  if (per) p.splice(1, 0, (per === 'AM' ? 'Morning shift (AM)' : 'Evening shift (PM)') + ' report.');
  if (c.autresEntrees) p.push('Other cash in: ' + c.autresEntrees + ' HTD' + (r.other_cash_in_detail ? ' (' + String(r.other_cash_in_detail) + ')' : '') + '.');
  if (r.employes_service) p.push('Staff on duty: ' + String(r.employes_service) + '.');
  if (r.notes) p.push('Employee note: ' + String(r.notes));
  if (!photoUrl) p.push('No photo attached.');
  return p.join(' ');
}

/** Ligne A–X pour Daily Station Reports. O = gaz reçu si la Mini App le fournit, sinon vide. */
function dsrConstruireLigne(r, prix, ligneRapports, photoUrl, nomStation) {
  var c = dsrCalculs(r, prix.prix);
  var cat = dsrCategories(r, c);
  var gaz = (r.gas_received === undefined || r.gas_received === '') ? '' : dsrNum(r.gas_received);
  return [
    dsrIsoDate(r.date_rapport),                                  // A Report Date
    nomStation,                                                  // B Station
    dsrNum(r.opening_meter), dsrNum(r.closing_meter), c.gallons, // C D E
    c.prixHTG, c.cashHTG, c.ouvHTG, c.ferHTG,                   // F G H I
    photoUrl ? '=HYPERLINK("' + photoUrl + '","View Photo")' : '', // J
    String(r.ref),                                               // K (référence = source)
    c.depensesHTG, c.transfertsHTG,                              // L M
    dsrNote(r, c, prix, ligneRapports, photoUrl),                // N
    gaz, '', '', dsrPeriode(r.periode), '', '',                  // O P Q R(période AM/PM) S T
    c.totalHTG, c.ecartHTG,                                      // U V
    cat.depenses, cat.transferts                                 // W X
  ];
}

/** Colonnes recalculées après correction (index 0-based) : C–I, L, M, O (si fourni), U–X. Jamais A, B, J, K, P–T. */
var DSR_COLS_CORRIGEABLES = [2, 3, 4, 5, 6, 7, 8, 11, 12, 20, 21, 22, 23];

/**
 * Index des lignes DSR (valeurs affichées, colonnes A–R) : la ligne qui porte cette réf en K, et les lignes
 * du même jour + station qui entrent en conflit (même période, ou l'une des deux est un rapport « journée »).
 */
function dsrChercher(affichage, dateIso, nomStation, ref, periode) {
  var res = { ligneRef: -1, memeJour: [] };
  var per = dsrPeriode(periode);
  for (var i = 1; i < affichage.length; i++) {
    var row = affichage[i];
    if (String(row[10]).trim() === ref) { res.ligneRef = i + 1; continue; }
    if (dsrIsoDate(row[0]) !== dateIso || String(row[1]).trim() !== nomStation) continue;
    var perLigne = dsrPeriode(row[17]);
    if (!per || !perLigne || per === perLigne) res.memeJour.push(i + 1);
  }
  return res;
}

/* ======================== Accès Google (Apps Script) ======================== */

function dsrClasseur_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('DSR_PRIVATE_SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var it = DriveApp.getFilesByName(DSR_PRIVATE_NAME);
  if (!it.hasNext()) throw new Error('Feuille privée introuvable : ' + DSR_PRIVATE_NAME);
  var f = it.next();
  if (it.hasNext()) throw new Error('Plusieurs fichiers « ' + DSR_PRIVATE_NAME + ' » : mettre son ID dans la propriété DSR_PRIVATE_SHEET_ID.');
  props.setProperty('DSR_PRIVATE_SHEET_ID', f.getId());
  return SpreadsheetApp.openById(f.getId());
}

function dsrLireObjets_(sheet) {
  var v = sheet.getDataRange().getValues();
  var h = v[0].map(String);
  var out = [];
  for (var i = 1; i < v.length; i++) {
    var o = { _ligne: i + 1 };
    h.forEach(function (k, j) { o[k] = v[i][j]; });
    out.push(o);
  }
  return out;
}

function dsrOnglet_(ss, nom, headers) {
  var sh = ss.getSheetByName(nom);
  if (!sh) { sh = ss.insertSheet(nom); sh.appendRow(headers); sh.setFrozenRows(1); }
  return sh;
}

function dsrPhotoUrl_(photoId) {
  if (!photoId) return '';
  return 'https://drive.google.com/file/d/' + String(photoId) + '/view';
}

function dsrIssue_(log, nomStation, type, description, photoUrl, ref) {
  log.appendRow([dsrIsoDate(new Date()), DSR_TAB, nomStation, type, description,
    photoUrl ? '=HYPERLINK("' + photoUrl + '","View Photo")' : '', ref, 'Open', 'Medium']);
}

/**
 * Synchronisation. Lancée toutes les 10 min (installerSyncDSR) ; peut aussi être lancée à la main.
 * Idempotente : relancer ne crée jamais de doublon.
 */
/* m1.56 (préparer 40 stations, 30/11/2026) : avant de tout relire, une « empreinte » rapide de ce que la copie utilise
 * (nombre de rapports et de corrections, colonne « annule_le », onglet Prix). Si rien n'a bougé depuis la dernière copie
 * complète, le passage s'arrête tout de suite. Une copie complète est quand même faite au moins toutes les 2 heures
 * (filet de sécurité pour une modification faite à la main dans la feuille). */
function dsrEmpreinte_(priv) {
  var r = priv.getSheetByName('Rapports'), c = priv.getSheetByName('Corrections'), p = priv.getSheetByName('Prix');
  var parts = [r ? r.getLastRow() : 0, c ? c.getLastRow() : 0];
  if (r && r.getLastRow() > 1) {
    var h = r.getRange(1, 1, 1, r.getLastColumn()).getValues()[0].map(String), j = h.indexOf('annule_le');
    if (j >= 0) parts.push(r.getRange(2, j + 1, r.getLastRow() - 1, 1).getValues().map(function (x) { return String(x[0]); }).join('|'));
  }
  if (p && p.getLastRow() > 0) parts.push(JSON.stringify(p.getRange(1, 1, p.getLastRow(), p.getLastColumn()).getValues()));
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, parts.join('#'), Utilities.Charset.UTF_8));
}
function synchroniserDSR() {
  if (!liensRrd_()) return 'pas de synchro DSR pour ce réseau';   // m1.58 : l'Activity Log est à RRD
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 'occupé';
  try {
    var priv = dsrClasseur_();
    var props = PropertiesService.getScriptProperties(), empreinte = '';
    try { empreinte = dsrEmpreinte_(priv); } catch (e) { console.error(e && e.stack || e); }
    if (empreinte && props.getProperty('DSR_EMPREINTE') === empreinte && Date.now() - (Number(props.getProperty('DSR_COMPLET_MS')) || 0) < 2 * 3600 * 1000) return 'rien de nouveau';
    var rapports = dsrLireObjets_(priv.getSheetByName('Rapports'));
    var prix = dsrLireObjets_(priv.getSheetByName('Prix'));
    var corr = dsrLireObjets_(priv.getSheetByName('Corrections'));
    var sync = dsrOnglet_(priv, DSR_SYNC_TAB, DSR_SYNC_HEADERS);
    var etats = dsrLireObjets_(sync);
    var parRef = {};
    etats.forEach(function (e) { parRef[String(e.ref)] = e; });

    var log = SpreadsheetApp.openById(DSR_ACTIVITY_LOG_ID);
    var dsr = log.getSheetByName(DSR_TAB);
    var issues = log.getSheetByName(DSR_ISSUES_TAB);
    var bilan = { ajoutes: 0, corriges: 0, conflits: 0, ignores: 0 };
    var affichage = null;
    function lireAffichage() {
      affichage = dsr.getRange(1, 1, dsr.getLastRow(), 18).getDisplayValues();
      return affichage;
    }
    lireAffichage();

    var annules = {};
    rapports.forEach(function (x) { if (String(x.annule_le || '').trim()) annules[String(x.ref)] = x; });
    // Les annulations d'abord, pour que le rapport renvoyé trouve la ligne à remplacer dans la même passe.
    rapports = rapports.filter(function (x) { return annules[String(x.ref)]; }).concat(rapports.filter(function (x) { return !annules[String(x.ref)]; }));

    rapports.forEach(function (r0) {
      var code = String(r0.station);
      if (DSR_STATIONS_ACTIVES.indexOf(code) < 0 || !r0.ref) return;
      if (DSR_DEBUT[code] && dsrIsoDate(r0.date_rapport) < DSR_DEBUT[code]) return;   // stations ajoutées le 26/11/2026 : pas les jours d'avant
      if (annules[String(r0.ref)]) { dsrTraiterAnnulation_(r0, parRef[String(r0.ref)], sync, dsr, affichage, bilan); return; }
      var nom = DSR_NOMS[code];
      var ref = String(r0.ref);
      var etat = parRef[ref];
      var mesCorr = corr.filter(function (c) { return String(c.ref) === ref; });
      var r = dsrAppliquerCorrections(r0, mesCorr);
      var dateIso = dsrIsoDate(r.date_rapport);
      var p = dsrPrixPour(prix, code, dateIso);
      var photo = dsrPhotoUrl_(r.photo_id);
      var now = new Date();

      if (!etat || etat.statut === 'SANS_PRIX') {
        if (!p) {
          if (!etat) {
            sync.appendRow([ref, code, dateIso, 'SANS_PRIX', '', now, 'Aucun prix en vigueur à cette date (onglet Prix).']);
            dsrIssue_(issues, nom, 'Mini App report: no price', 'Report ' + ref + ' (' + dateIso + ') cannot go to Daily Station Reports: no price set for this date in the Mini App (Prix). Set the price; the next sync adds it.', photo, ref);
            parRef[ref] = { statut: 'SANS_PRIX', _ligne: sync.getLastRow() };
          }
          bilan.ignores++; return;
        }
        var t = dsrChercher(affichage, dateIso, nom, ref, r.periode);
        var idsCorr = mesCorr.map(function (c) { return c.id; }).join(',');
        if (t.ligneRef > 0) {   // déjà écrit (ex. état perdu) : on ne réécrit pas
          dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'OK', idsCorr, now, 'Ligne DSR ' + t.ligneRef + ' (déjà présente)']);
          return;
        }
        // Le rapport renvoyé remplace automatiquement la ligne d'un rapport annulé (même station, jour, période).
        var annuleesIci = t.memeJour.filter(function (n) { return annules[String(affichage[n - 1][10]).trim()]; });
        if (t.memeJour.length && annuleesIci.length === t.memeJour.length) {
          var nA = annuleesIci[0], ancienneRef = String(affichage[nA - 1][10]).trim(), a0 = annules[ancienneRef];
          var lr = dsrConstruireLigne(r, p, r0._ligne, photo, nom);
          var anciennes = dsrArchiver_(priv, dsr, nA, ref);
          lr[13] += ' | REPLACES Mini App report ' + ancienneRef + ' cancelled on ' + String(a0.annule_le) + ' by ' + String(a0.annule_par || '?') +
            ' (reason: ' + String(a0.motif_annulation || '') + '); previous values archived in the private sheet "' + DSR_ARCHIVE_TAB + '".';
          if (!lr[9]) lr[9] = anciennes[9];
          for (var j = 14; j <= 19; j++) if (lr[j] === '' && j !== 17) lr[j] = anciennes[j];
          dsr.getRange(nA, 1, 1, 24).setValues([lr]);
          dsr.getRange(nA, 1).setNumberFormat('yyyy-mm-dd');
          dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'OK', idsCorr, now, 'Ligne DSR ' + nA + ' (remplace ' + ancienneRef + ', annulé)']);
          var eA = parRef[ancienneRef];
          if (eA) dsrEcrireEtat_(sync, eA, [ancienneRef, code, dateIso, 'ANNULÉ_REMPLACÉ', eA.corrections_appliquees || '', now, 'Remplacé par ' + ref + ' (ligne DSR ' + nA + ')']);
          lireAffichage();
          bilan.ajoutes++; return;
        }
        if (t.memeJour.length) {
          dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'CONFLIT', '', now, 'Ligne(s) DSR déjà présente(s) : ' + t.memeJour.join(', ')]);
          dsrIssue_(issues, nom, 'Duplicate daily report (Mini App vs existing row)',
            'Mini App report ' + ref + ' for ' + dateIso + ' was NOT written: Daily Station Reports already has row(s) ' + t.memeJour.join(', ') +
            ' for this station and date. Owner to choose: keep the existing row (dsrResoudreConflit("' + ref + '","garder")) or replace it with the app values, old values archived (dsrResoudreConflit("' + ref + '","remplacer")).', photo, ref);
          bilan.conflits++; return;
        }
        var ligne = dsrConstruireLigne(r, p, r0._ligne, photo, nom);
        var n = dsr.getLastRow() + 1;
        dsr.getRange(n, 1, 1, 24).setValues([ligne]);
        dsr.getRange(n, 1).setNumberFormat('yyyy-mm-dd');
        dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'OK', idsCorr, now, 'Ligne DSR ' + n]);
        lireAffichage();
        bilan.ajoutes++; return;
      }

      if (etat.statut === 'OK' || etat.statut === 'REMPLACÉ') {
        var deja = String(etat.corrections_appliquees || '').split(',').filter(String);
        var nouvelles = mesCorr.filter(function (c) { return deja.indexOf(String(c.id)) < 0; });
        if (!nouvelles.length) return;
        var t2 = dsrChercher(affichage, dateIso, nom, ref, r.periode);
        if (t2.ligneRef < 0) {
          if (etat.statut !== 'LIGNE_INTROUVABLE') {
            dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'LIGNE_INTROUVABLE', etat.corrections_appliquees, now, 'Ligne DSR avec la réf introuvable : correction non reportée.']);
            dsrIssue_(issues, nom, 'Mini App correction not applied', 'Correction(s) to ' + ref + ' could not be copied: no Daily Station Reports row carries this reference in column K anymore.', photo, ref);
          }
          return;
        }
        if (!p) return;
        dsrAppliquerSurLigne_(dsr, t2.ligneRef, dsrConstruireLigne(r, p, r0._ligne, photo, nom), nouvelles, r.gas_received);
        dsrEcrireEtat_(sync, etat, [ref, code, dateIso, etat.statut, mesCorr.map(function (c) { return c.id; }).join(','), now, 'Ligne DSR ' + t2.ligneRef + ' corrigée']);
        bilan.corriges++;
      }
    });
    bilan.presence = dsrPresence_(log, rapports, corr);
    if (empreinte) { props.setProperty('DSR_EMPREINTE', empreinte); props.setProperty('DSR_COMPLET_MS', String(Date.now())); }
    return JSON.stringify(bilan);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Onglet « Présence employés » de l'Activity Log : une ligne par rapport de la Mini App (toutes les stations),
 * pour construire les plannings. Jamais de doublon (clé = réf.). Un rapport annulé garde sa ligne avec Statut « annulé » ;
 * une correction du champ employés met à jour la colonne D.
 */
function dsrPresence_(log, rapports, corr) {
  var sh = log.getSheetByName(DSR_PRESENCE_TAB);
  if (!sh) { sh = log.insertSheet(DSR_PRESENCE_TAB); sh.appendRow(DSR_PRESENCE_HEADERS); sh.setFrozenRows(1); }
  var n = sh.getLastRow();
  var existants = {};
  if (n > 1) sh.getRange(2, 1, n - 1, 10).getValues().forEach(function (row, i) { existants[String(row[7])] = { ligne: i + 2, row: row }; });
  var ajout = 0;
  rapports.forEach(function (r0) {
    if (!r0.ref) return;
    var ref = String(r0.ref);
    var r = dsrAppliquerCorrections(r0, corr.filter(function (c) { return String(c.ref) === ref; }));
    var noms = String(r.employes_service || '').trim();
    var statut = String(r0.annule_le || '').trim() ? 'annulé' : 'valide';
    var per = dsrPeriode(r.periode);
    var e = existants[ref];
    if (e) {
      if (String(e.row[3]) !== noms) { sh.getRange(e.ligne, 4, 1, 2).setValues([[noms, noms ? noms.split(',').length : 0]]); }
      if (String(e.row[8]) !== statut) sh.getRange(e.ligne, 9).setValue(statut);
      return;
    }
    sh.appendRow([dsrIsoDate(r.date_rapport), DSR_NOMS[String(r.station)] || String(r.station), per === 'AM' ? 'Matin' : per === 'PM' ? 'Soir' : 'Journée',
      noms, noms ? noms.split(',').length : 0, String(r.employe || ''), String(r.soumis_le || ''), ref, statut,
      'Mini App, feuille privée « ' + DSR_PRIVATE_NAME + ' » › Rapports ligne ' + r0._ligne]);
    sh.getRange(sh.getLastRow(), 1).setNumberFormat('yyyy-mm-dd');
    ajout++;
  });
  return ajout;
}

/**
 * Rapport annulé dans la Mini App.
 *  - Jamais écrit dans DSR → statut ANNULÉ, rien d'autre.
 *  - Déjà écrit → la ligne reste (rien n'est effacé) ; la note N indique l'annulation ; le rapport renvoyé
 *    remplacera cette ligne (anciennes valeurs archivées).
 */
function dsrTraiterAnnulation_(r0, etat, sync, dsr, affichage, bilan) {
  var ref = String(r0.ref), code = String(r0.station), dateIso = dsrIsoDate(r0.date_rapport), now = new Date();
  if (etat && (etat.statut === 'ANNULÉ' || etat.statut === 'ANNULÉ_EN_DSR' || etat.statut === 'ANNULÉ_REMPLACÉ' || etat.statut === 'GARDÉ_EXISTANT')) return;
  var n = -1;
  for (var i = 1; i < affichage.length; i++) if (String(affichage[i][10]).trim() === ref) { n = i + 1; break; }
  if (n < 0) {
    dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'ANNULÉ', etat ? etat.corrections_appliquees || '' : '', now, 'Annulé avant d\'être écrit dans DSR (' + String(r0.motif_annulation || '') + ')']);
    bilan.ignores++; return;
  }
  var cell = dsr.getRange(n, 14);
  cell.setValue(String(cell.getValue() || '') + ' | CANCELLED in the Mini App on ' + String(r0.annule_le) + ' by ' + String(r0.annule_par || '?') +
    ' (reason: ' + String(r0.motif_annulation || '') + ') — waiting for the station to resend; this row will be replaced by the new report.');
  dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'ANNULÉ_EN_DSR', etat ? etat.corrections_appliquees || '' : '', now, 'Ligne DSR ' + n + ' marquée annulée']);
}

/** Copie les valeurs A–X (formules comprises) d'une ligne DSR dans l'onglet privé « Archive DSR ». Retourne les anciennes valeurs. */
function dsrArchiver_(priv, dsr, n, refRemplacante) {
  var formules = dsr.getRange(n, 1, 1, 24).getFormulas()[0], valeurs = dsr.getRange(n, 1, 1, 24).getValues()[0];
  var anciennes = formules.map(function (f, j) { return f || valeurs[j]; });
  var arch = dsrOnglet_(priv, DSR_ARCHIVE_TAB, ['archive_le', 'ref_remplacante', 'ligne_dsr'].concat('ABCDEFGHIJKLMNOPQRSTUVWX'.split('')));
  arch.appendRow([new Date(), refRemplacante, n].concat(anciennes.map(function (v) { return (typeof v === 'string' && v.charAt(0) === '=') ? "'" + v : v; })));
  return anciennes;
}

function dsrEcrireEtat_(sync, etat, valeurs) {
  if (etat && etat._ligne) sync.getRange(etat._ligne, 1, 1, valeurs.length).setValues([valeurs]);
  else sync.appendRow(valeurs);
}

function dsrAppliquerSurLigne_(dsr, n, ligne, nouvelles, gaz) {
  var cur = dsr.getRange(n, 1, 1, 24).getValues()[0];
  var cols = DSR_COLS_CORRIGEABLES.slice();
  if (gaz !== undefined && gaz !== '') cols.push(14);
  cols.forEach(function (j) { cur[j] = ligne[j]; });
  var lignesNote = nouvelles.map(function (c) {
    var h = c.horodatage instanceof Date ? Utilities.formatDate(c.horodatage, DSR_TZ, 'yyyy-MM-dd HH:mm') : String(c.horodatage);
    return 'CORRIGÉ le ' + h + ' par ' + c.editeur + ' (' + c.role + ') : ' + c.champ + ' ' + c.ancienne_valeur + ' → ' + c.nouvelle_valeur + ' (HTD si montant), motif : ' + c.motif + '.';
  });
  cur[13] = String(cur[13] || '') + ' | ' + lignesNote.join(' | ');
  // On n'écrit que les colonnes C–I, L–O, U–X : A, B, J, K et P–T restent intacts (formules et liens conservés).
  dsr.getRange(n, 3, 1, 7).setValues([cur.slice(2, 9)]);
  dsr.getRange(n, 12, 1, 4).setValues([cur.slice(11, 15)]);
  dsr.getRange(n, 21, 1, 4).setValues([cur.slice(20, 24)]);
}

/**
 * Décision du propriétaire sur un conflit (même jour + station déjà présent).
 *  - 'garder'    : la ligne existante reste ; on ajoute la réf Mini App dans sa note N.
 *  - 'remplacer' : les anciennes valeurs A–X sont copiées dans l'onglet privé « Archive DSR »,
 *                  puis la ligne est remplacée par les valeurs de la Mini App (lien photo d'origine conservé
 *                  dans l'archive). Si plusieurs lignes existent, la première est remplacée, les autres restent.
 */
function dsrResoudreConflit(ref, choix) {
  if (!liensRrd_()) throw new Error('pas de synchro DSR pour ce réseau');   // m1.58
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var priv = dsrClasseur_();
    var sync = dsrOnglet_(priv, DSR_SYNC_TAB, DSR_SYNC_HEADERS);
    var etat = dsrLireObjets_(sync).filter(function (e) { return String(e.ref) === ref; })[0];
    if (!etat || etat.statut !== 'CONFLIT') throw new Error('Pas de conflit ouvert pour ' + ref);
    var r0 = dsrLireObjets_(priv.getSheetByName('Rapports')).filter(function (x) { return String(x.ref) === ref; })[0];
    var corr = dsrLireObjets_(priv.getSheetByName('Corrections')).filter(function (c) { return String(c.ref) === ref; });
    var r = dsrAppliquerCorrections(r0, corr);
    var code = String(r0.station), nom = DSR_NOMS[code], dateIso = dsrIsoDate(r.date_rapport);
    var dsr = SpreadsheetApp.openById(DSR_ACTIVITY_LOG_ID).getSheetByName(DSR_TAB);
    var aff = dsr.getRange(1, 1, dsr.getLastRow(), 18).getDisplayValues();
    var t = dsrChercher(aff, dateIso, nom, ref, r.periode);
    if (!t.memeJour.length) throw new Error('La ligne en conflit n\'existe plus ; relancer synchroniserDSR().');
    var n = t.memeJour[0];
    var ids = corr.map(function (c) { return c.id; }).join(',');
    if (choix === 'garder') {
      var cell = dsr.getRange(n, 14);
      cell.setValue(String(cell.getValue() || '') + ' | Mini App report ' + ref + ' exists for this day (kept in the private sheet only; owner chose to keep this row, ' + dsrIsoDate(new Date()) + ').');
      dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'GARDÉ_EXISTANT', ids, new Date(), 'Ligne DSR ' + n + ' conservée']);
    } else if (choix === 'remplacer') {
      var p = dsrPrixPour(dsrLireObjets_(priv.getSheetByName('Prix')), code, dateIso);
      if (!p) throw new Error('Aucun prix en vigueur pour ' + dateIso);
      var anciennes = dsrArchiver_(priv, dsr, n, ref);
      var ligne = dsrConstruireLigne(r, p, r0._ligne, dsrPhotoUrl_(r.photo_id), nom);
      ligne[13] += ' | REPLACED ' + dsrIsoDate(new Date()) + ' by owner decision; previous values archived in the private sheet "' + DSR_ARCHIVE_TAB + '" (old Telegram msg ' + anciennes[10] + ').';
      for (var j = 14; j <= 19; j++) if (ligne[j] === '' && j !== 17) ligne[j] = anciennes[j];   // O–T : on garde l'existant (sauf R, la période du rapport)
      if (!ligne[17]) ligne[17] = anciennes[17];
      if (!ligne[9]) ligne[9] = anciennes[9];   // pas de photo dans l'app : on garde le lien photo existant
      dsr.getRange(n, 1, 1, 24).setValues([ligne]);
      dsr.getRange(n, 1).setNumberFormat('yyyy-mm-dd');
      dsrEcrireEtat_(sync, etat, [ref, code, dateIso, 'REMPLACÉ', ids, new Date(), 'Ligne DSR ' + n + ' remplacée (archive)']);
    } else {
      throw new Error('choix = "garder" ou "remplacer"');
    }
  } finally { lock.releaseLock(); }
}

/** Installe la synchro toutes les 10 minutes (une seule fois). */
function installerSyncDSR() {
  if (!liensRrd_()) return 'pas de synchro DSR pour ce réseau';   // m1.58
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'synchroniserDSR') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('synchroniserDSR').timeBased().everyMinutes(10).create();
  return 'Synchro DSR installée (10 min). Stations actives : ' + DSR_STATIONS_ACTIVES.join(', ');
}