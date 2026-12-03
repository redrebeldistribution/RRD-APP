/* ============================ Pointage des employés (m1.64, propriétaire 02/12/2026) ============================
 * Décisions du propriétaire (02/12/2026) :
 *  - chaque employé pointe son arrivée et son départ sur le téléphone de la station ou du camion : son nom, un selfie pris
 *    maintenant (jamais la galerie), l'heure et la position GPS ;
 *  - « sur place » = 100 m autour de la station. Si le GPS du téléphone est trop imprécis pour le dire (précision plus large
 *    que 100 m), le pointage est marqué « position imprécise », jamais « hors station » ;
 *  - hors station, sans GPS, ou pointage oublié rattrapé plus tard : l'employé écrit une raison et la direction confirme ou refuse ;
 *  - en marche partout en même temps (toutes les stations et tous les camions).
 * Une ligne par pointage dans l'onglet « Pointage » de la feuille privée ; selfie dans un dossier Drive privé.
 * La position de chaque station est dans l'onglet « Pointage – lieux » : la direction l'enregistre dans l'onglet Pointage du
 * tableau de bord (à partir d'un pointage fait à la station). Tant qu'elle manque, la distance n'est pas contrôlée.
 * Rien n'est jamais supprimé : un refus garde la ligne avec son statut.
 */
var PT_ONGLET = 'Pointage';
var PT_ENTETES = ['cid', 'date', 'heure', 'pris_le', 'recu_le', 'lieu', 'employe_id', 'employe', 'sens', 'oubli', 'heure_declaree', 'lat', 'lon', 'precision_m',
  'distance_m', 'gps', 'motif', 'statut', 'decide_par', 'decide_le', 'decision_note', 'fichier_id', 'appareil', 'note', 'visage', 'ressemblance'];   // ressemblance : m1.67   // visage : m1.66
var PT_LIEUX = 'Pointage – lieux';
var PT_LIEUX_ENTETES = ['lieu', 'lat', 'lon', 'regle_par', 'regle_le', 'source'];
var PT_RAYON = 100;            // mètres (propriétaire, 02/12/2026)
var PT_MAX_OCTETS = 1200000;
var PT_GPS_LIB = { ok: 'sur place', hors: 'hors station', imprecis: 'position imprécise', absent: 'sans GPS', camion: 'camion', inconnu: 'position de la station pas encore enregistrée' };

function ptFeuille_() {
  var sh = ss_().getSheetByName(PT_ONGLET);
  if (!sh) {
    sh = ss_().insertSheet(PT_ONGLET);
    sh.getRange(1, 1, sh.getMaxRows(), PT_ENTETES.length).setNumberFormat('@');
    sh.appendRow(PT_ENTETES); sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < PT_ENTETES.length) {   // m1.66 : colonnes ajoutées après coup (visage)
    sh.getRange(1, sh.getLastColumn() + 1, 1, PT_ENTETES.length - sh.getLastColumn()).setValues([PT_ENTETES.slice(sh.getLastColumn())]);
  }
  return sh;
}
function ptLieuxFeuille_() {
  var sh = ss_().getSheetByName(PT_LIEUX);
  if (!sh) { sh = ss_().insertSheet(PT_LIEUX); sh.getRange(1, 1, sh.getMaxRows(), PT_LIEUX_ENTETES.length).setNumberFormat('@'); sh.appendRow(PT_LIEUX_ENTETES); sh.setFrozenRows(1); }
  return sh;
}
function ptLire_(max) {
  var sh = ptFeuille_(), n = sh.getLastRow();
  if (n < 2) return [];
  var from = max ? Math.max(2, n - max + 1) : 2;
  /* m1.68 : Sheets transforme « 2026-12-02 » et « 18:42 » en vraies dates à l'ajout de la ligne. On relit alors le texte
   * affiché (jamais l'heure recalculée : un temps seul est daté de 1899 et le fuseau d'époque le décalerait). */
  var rg = sh.getRange(from, 1, n - from + 1, PT_ENTETES.length), val = rg.getValues(), aff = rg.getDisplayValues();
  return val.map(function (r, i) {
    var o = { ligne: from + i };
    PT_ENTETES.forEach(function (k, j) { o[k] = r[j] instanceof Date ? ptDateTexte_(k, r[j], aff[i][j]) : String(r[j] === null ? '' : r[j]); });
    return o;
  }).filter(function (o) { return o.cid; });
}
function ptDateTexte_(k, v, affiche) {
  var a = String(affiche || '').trim(), m;
  if (k === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(a) ? a : Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  if (k === 'heure' || k === 'heure_declaree') return (m = a.match(/^(\d{1,2}):(\d{2})/)) ? ('0' + m[1]).slice(-2) + ':' + m[2] : a;
  return (m = a.match(/^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2}):(\d{2})$/)) ? m[1] + ' ' + ('0' + m[2]).slice(-2) + ':' + m[3] + ':' + m[4] : phTexte_(v);
}
function ptLieux_() {
  var o = {};
  camLignes_(ptLieuxFeuille_(), PT_LIEUX_ENTETES.length).forEach(function (r) {
    var l = String(r[0] || '').trim().toUpperCase(), lat = Number(r[1]), lon = Number(r[2]);
    if (l && isFinite(lat) && isFinite(lon) && (lat || lon)) o[l] = { lat: lat, lon: lon, regle_par: String(r[3] || ''), regle_le: r[4] instanceof Date ? phTexte_(r[4]) : String(r[4] || '') };
  });
  return o;
}
function ptDistance_(a, b, c, d) {   // mètres entre deux points GPS
  var R = 6371000, r = Math.PI / 180, dl = (c - a) * r, dn = (d - b) * r;
  var x = Math.sin(dl / 2) * Math.sin(dl / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dn / 2) * Math.sin(dn / 2);
  return Math.round(2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)));
}
/** Classement de la position d'un pointage. Même règle sur le téléphone (pour demander la raison) et ici (qui décide). */
function ptGps_(lieu, lat, lon, prec, lieux) {
  if (/^CAM:/.test(lieu)) return { gps: lat === '' ? 'absent' : 'camion', distance: '' };
  if (lat === '' || lon === '') return { gps: 'absent', distance: '' };
  var s = lieux[lieu];
  if (!s) return { gps: 'inconnu', distance: '' };
  var d = ptDistance_(s.lat, s.lon, Number(lat), Number(lon)), p = Number(prec) || 0;
  if (d <= PT_RAYON) return { gps: 'ok', distance: d };
  if (p > PT_RAYON && d - p <= PT_RAYON) return { gps: 'imprecis', distance: d };
  return { gps: 'hors', distance: d };
}
function ptLieuDe_(app) {
  if (app.role === 'camion' && app.camion) return { code: 'CAM:' + app.camion.code, nom: '🚚 ' + app.camion.nom, st: { code: 'CAM-' + app.camion.code, nom: app.camion.nom } };
  if (!app.role && app.station) return { code: String(app.station.code), nom: String(app.station.nom), st: app.station };
  throw new UserError('Le pointage se fait sur le téléphone d\'une station ou d\'un camion.', 'FORBIDDEN');
}
/** Employés à proposer sur ce téléphone : ceux de la fiche RH affectés ici d'abord, puis les autres actifs. */
function ptEmployes_(lieu) {
  var l = [];
  try { l = rhLire_(RHE).filter(function (e) { return e.statut !== 'parti'; }); } catch (e) { return []; }
  return l.map(function (e) { return { id: e.id, nom: String((e.prenom ? e.prenom + ' ' : '') + e.nom).trim(), ici: e.affectation === lieu ? 1 : 0 }; })
    .filter(function (e) { return e.nom; })
    .sort(function (a, b) { return b.ici - a.ici || (a.nom < b.nom ? -1 : 1); });
}
/** Ajouté à la réponse « init » des téléphones de station et de camion. */
function ptInit_(app) {
  var L; try { L = ptLieuDe_(app); } catch (e) { return null; }
  var lieux = ptLieux_(), auj = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var duJour = ptLire_(3000).filter(function (r) { return r.lieu === L.code && r.date === auj && r.statut !== 'refusé' && !tstAvant_(L.code, r.recu_le); })
    .map(function (r) { return { cid: r.cid, employe_id: r.employe_id, employe: r.employe, sens: r.sens, heure: r.heure, statut: r.statut }; });
  // m1.69 (propriétaire, 02/12/2026) : le téléphone apprend les décisions du bureau (3 derniers jours) pour montrer un refus à l'employé
  var lim = Utilities.formatDate(new Date(Date.now() - 3 * 864e5), TZ, 'yyyy-MM-dd');
  var decisions = ptLire_(3000).filter(function (r) { return r.lieu === L.code && r.date >= lim && (r.statut === 'refusé' || r.statut === 'confirmé'); })
    .map(function (r) { return { cid: r.cid, statut: r.statut, note: r.decision_note, par: r.decide_par, le: r.decide_le, employe: r.employe, sens: r.sens, date: r.date, heure: r.heure }; });
  return { lieu: L.code, position: lieux[L.code] ? { lat: lieux[L.code].lat, lon: lieux[L.code].lon } : null, rayon: PT_RAYON, employes: ptEmployes_(L.code), aujourdhui: duJour, date: auj, decisions: decisions };
}

/** Un pointage envoyé par un téléphone (le même cid deux fois n'est gardé qu'une fois). */
function pointer_(app, p) {
  var L = ptLieuDe_(app);
  var cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) throw new UserError('Pointage sans identifiant.');
  var sens = String(p.sens) === 'sortie' ? 'sortie' : String(p.sens) === 'entree' ? 'entree' : '';
  if (!sens) throw new UserError('Choisissez Arrivée ou Départ.');
  var nom = String(p.employe || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (nom.length < 2) throw new UserError('Choisissez ou écrivez le nom de l\'employé.');
  var emp = null, eid = String(p.employe_id || '');
  if (eid) { emp = ptEmployes_(L.code).filter(function (e) { return e.id === eid; })[0] || null; if (emp) nom = emp.nom; }
  var m = String(p.photo || '').match(/^data:image\/jpeg;base64,(.+)$/);
  if (!m) throw new UserError('Le selfie manque. Reprenez le pointage.');
  var octets = Utilities.base64Decode(m[1]);
  if (octets.length > PT_MAX_OCTETS) throw new UserError('Photo trop lourde.');
  var recu = new Date(), pris = new Date(Number(p.pris_ms) || 0), notes = [];
  if (!(pris.getTime() > 0) || pris.getTime() > recu.getTime() + 10 * 60000) { notes.push('Heure du téléphone refusée : heure de réception utilisée'); pris = recu; }
  else if (recu.getTime() - pris.getTime() > 8 * 864e5) throw new UserError('Pointage trop ancien (plus de 8 jours).');
  var oubli = !!p.oubli, declaree = '';
  if (oubli) {
    declaree = String(p.heure_declaree || '').trim();
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(declaree)) throw new UserError('Écrivez la vraie heure d\'arrivée ou de départ.');
    var dms = Utilities.parseDate(declaree + ':00', TZ, 'yyyy-MM-dd HH:mm:ss').getTime();
    if (dms > pris.getTime() + 5 * 60000) throw new UserError('L\'heure oubliée ne peut pas être après maintenant.');
    if (pris.getTime() - dms > 3 * 864e5) throw new UserError('Un pointage oublié se rattrape dans les 3 jours. Au-delà, voyez la direction.');
  }
  var num = function (v, lim) { var n = Number(v); return v === '' || v === null || v === undefined || !isFinite(n) || Math.abs(n) > lim || n === 0 ? '' : Math.round(n * 1e6) / 1e6; };
  var lat = num(p.lat, 90), lon = num(p.lon, 180), prec = lat === '' || lon === '' ? '' : Math.round(Number(p.precision) || 0);
  if (lat === '' || lon === '') { lat = ''; lon = ''; }
  var g = ptGps_(L.code, lat, lon, prec, ptLieux_());
  var motif = String(p.motif || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  // m1.66 (propriétaire 02/12/2026) : le téléphone vérifie qu'il y a un visage sur le selfie (oui / non / ? = pas pu vérifier).
  // « non » : l'employé a insisté après deux essais sans visage → la direction doit confirmer.
  var visage = { oui: 'oui', non: 'non' }[String(p.visage || '')] || '?';
  if (visage === 'non') notes.push('Aucun visage détecté sur le selfie');
  // m1.67 (propriétaire 02/12/2026) : comparaison automatique avec la photo de référence (Amazon Rekognition), si les clés AWS
  // sont dans les propriétés du script. Moins de PT_SEUIL_VISAGE % de ressemblance → « à confirmer ». Une panne ne bloque jamais le pointage.
  var ress = '';
  if (emp && visage !== 'non') {
    var cmp = ptComparer_(emp.id, octets);
    if (cmp !== null) {
      ress = String(cmp);
      if (cmp < PT_SEUIL_VISAGE) notes.push('Visage différent de la photo de référence (' + cmp + ' %)');
    }
  }
  var aConfirmer = oubli || g.gps === 'hors' || g.gps === 'absent' || visage === 'non' || (ress !== '' && Number(ress) < PT_SEUIL_VISAGE);
  if (aConfirmer && motif.length < 3) notes.push('Raison manquante');
  if (!emp) notes.push('Nom hors fiche RH');
  var quand = oubli ? Utilities.parseDate(declaree + ':00', TZ, 'yyyy-MM-dd HH:mm:ss') : pris;
  var date = Utilities.formatDate(quand, TZ, 'yyyy-MM-dd'), heure = Utilities.formatDate(quand, TZ, 'HH:mm');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var sh = ptFeuille_(), n = sh.getLastRow();
    if (n > 1) {
      var from = Math.max(2, n - 2999), cids = sh.getRange(from, 1, n - from + 1, 1).getValues();
      for (var i = 0; i < cids.length; i++) if (String(cids[i][0]) === cid) return { recu: true, deja: true, cid: cid };
    }
    var nomF = L.code.replace(':', '-') + '_' + date + '_' + heure.replace(':', '') + '_' + sens + '_' + nom.replace(/[^\wÀ-ÿ-]+/g, '_').slice(0, 40) + '.jpg';
    var f = phDossier_(L.st, date, 'PT', 'RRD – Pointage (selfies, privé)').createFile(Utilities.newBlob(octets, 'image/jpeg', nomF));
    f.setDescription('Pointage (application RRD) — ' + L.nom + ' — ' + nom + ' — ' + sens + ' — ' + cid);
    var statut = aConfirmer ? 'à confirmer' : 'ok';
    sh.appendRow([cid, date, heure, Utilities.formatDate(pris, TZ, 'yyyy-MM-dd HH:mm:ss'), Utilities.formatDate(recu, TZ, 'yyyy-MM-dd HH:mm:ss'), L.code,
      emp ? emp.id : '', nom, sens, oubli ? 'oui' : '', declaree, String(lat), String(lon), String(prec), String(g.distance), g.gps, motif, statut, '', '', '', f.getId(), app.id, notes.join(' ; '), visage, ress]);
    return { recu: true, cid: cid, statut: statut, gps: g.gps, distance: g.distance, heure: heure, date: date };
  } finally { lock.releaseLock(); }
}

/* ---------- Tableau de bord ---------- */
function ptNoms_() {
  var noms = {}; stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); });
  camions_().forEach(function (c) { noms['CAM:' + c.code] = '🚚 ' + c.nom; });
  return noms;
}
function ptMinutes_(h) { var m = String(h || '').match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
/** Fiche de présence : une ligne par employé et par jour (arrivée, départ, heures), plus les pointages à confirmer. */
function pointageBureau_(p) {
  var auj = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), ok = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')); };
  var au = ok(p.au) ? String(p.au) : auj, du = ok(p.du) ? String(p.du) : au;
  if (du > au) { var t = du; du = au; au = t; }
  var noms = ptNoms_(), lieux = ptLieux_(), tous = ptLire_(20000);
  var liste = tous.filter(function (r) { return r.date >= du && r.date <= au && (!p.lieu || r.lieu === String(p.lieu)); });
  var jours = {};
  liste.filter(function (r) { return r.statut !== 'refusé'; }).sort(function (a, b) { return a.date + a.heure < b.date + b.heure ? -1 : 1; }).forEach(function (r) {
    var k = r.date + '|' + r.lieu + '|' + (r.employe_id || r.employe.toLowerCase());
    var j = jours[k] = jours[k] || { date: r.date, lieu: r.lieu, lieu_nom: noms[r.lieu] || r.lieu, employe: r.employe, employe_id: r.employe_id, arrivee: '', depart: '', minutes: 0, ouvert: '', alertes: [] };
    if (r.sens === 'entree') { if (!j.arrivee) j.arrivee = r.heure; if (j.ouvert) j.alertes.push('deux arrivées sans départ'); j.ouvert = r.heure; }
    else {
      j.depart = r.heure;
      if (j.ouvert) { var a = ptMinutes_(j.ouvert), b = ptMinutes_(r.heure); if (a !== null && b !== null && b >= a) j.minutes += b - a; j.ouvert = ''; }
      else j.alertes.push('départ sans arrivée');
    }
    if (r.gps === 'hors') j.alertes.push('hors station (' + r.distance_m + ' m)');
    if (r.gps === 'absent') j.alertes.push('sans GPS');
    if (r.gps === 'imprecis') j.alertes.push('position imprécise');
    if (r.oubli === 'oui') j.alertes.push('pointage oublié');
    if (r.visage === 'non') j.alertes.push('pas de visage');
    if (r.ressemblance !== '' && Number(r.ressemblance) < PT_SEUIL_VISAGE) j.alertes.push('visage différent (' + r.ressemblance + ' %)');
    if (r.statut === 'à confirmer') j.alertes.push('à confirmer');
  });
  var fiche = Object.keys(jours).map(function (k) {
    var j = jours[k];
    if (j.ouvert) j.alertes.push(j.date < auj ? 'départ manquant' : 'encore au travail');
    delete j.ouvert;
    j.heures = Math.round(j.minutes / 6) / 10;
    j.alertes = j.alertes.filter(function (x, i, l) { return l.indexOf(x) === i; });
    return j;
  }).sort(function (a, b) { return a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.lieu_nom !== b.lieu_nom ? (a.lieu_nom < b.lieu_nom ? -1 : 1) : (a.employe < b.employe ? -1 : 1); });
  var aConfirmer = tous.filter(function (r) { return r.statut === 'à confirmer'; }).slice(-200).reverse();
  var vue = function (r) {
    return { cid: r.cid, date: r.date, heure: r.heure, pris_le: r.pris_le, lieu: r.lieu, lieu_nom: noms[r.lieu] || r.lieu, employe: r.employe, employe_id: r.employe_id, sens: r.sens, oubli: r.oubli === 'oui',
      heure_declaree: r.heure_declaree, distance: r.distance_m, precision: r.precision_m, lat: r.lat, lon: r.lon, gps: r.gps, gps_lib: PT_GPS_LIB[r.gps] || r.gps, motif: r.motif, statut: r.statut,
      decide_par: r.decide_par, decide_le: r.decide_le, decision_note: r.decision_note, photo: r.fichier_id, note: r.note, visage: r.visage, ressemblance: r.ressemblance };
  };
  // Stations sans position enregistrée : proposition = le pointage le plus précis fait à cette station (moins de 40 m de précision)
  var sansPos = stations_().filter(function (s) { return estVrai_(s.actif) && !lieux[String(s.code)]; }).map(function (s) {
    var c = String(s.code), best = null;
    tous.forEach(function (r) { if (r.lieu === c && r.lat !== '' && Number(r.precision_m) > 0 && Number(r.precision_m) <= 40 && (!best || Number(r.precision_m) < Number(best.precision_m))) best = r; });
    return { lieu: c, nom: String(s.nom), proposition: best ? { cid: best.cid, lat: best.lat, lon: best.lon, precision: best.precision_m, employe: best.employe, date: best.date, heure: best.heure } : null };
  });
  return { du: du, au: au, aujourdhui: auj, rayon: PT_RAYON, fiche: fiche, pointages: liste.slice().reverse().slice(0, 500).map(vue), a_confirmer: aConfirmer.map(vue),
    lieux: Object.keys(lieux).map(function (k) { return { lieu: k, nom: noms[k] || k, lat: lieux[k].lat, lon: lieux[k].lon, regle_par: lieux[k].regle_par, regle_le: lieux[k].regle_le }; }),
    sans_position: sansPos, choix_lieux: Object.keys(noms).map(function (k) { return { code: k, nom: noms[k] }; }) };
}
/** Direction : confirmer ou refuser un pointage « à confirmer ». */
function pointageDecider_(ctx, p) {
  var dec = String(p.decision) === 'confirmé' ? 'confirmé' : String(p.decision) === 'refusé' ? 'refusé' : '';
  if (!dec) throw new UserError('Choisissez Confirmer ou Refuser.');
  var note = String(p.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (dec === 'refusé' && note.length < 3) throw new UserError('Écrivez pourquoi le pointage est refusé.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var r = ptLire_(20000).filter(function (x) { return x.cid === String(p.cid); })[0];
    if (!r) throw new UserError('Pointage introuvable.');
    if (r.statut !== 'à confirmer') throw new UserError('Ce pointage est déjà ' + r.statut + '.');
    var sh = ptFeuille_(), c = PT_ENTETES.indexOf('statut') + 1;
    sh.getRange(r.ligne, c, 1, 4).setValues([[dec, ctx.nom, maintenant_(), note]]);
    journal_(ctx, 'pointage-' + (dec === 'confirmé' ? 'confirme' : 'refuse'), r.cid + ' ' + r.employe + ' ' + r.date + ' ' + r.heure + (note ? ' : ' + note : ''));
  } finally { lock.releaseLock(); }
  return pointageBureau_(p);
}
/** Direction : enregistrer la position d'une station (à partir d'un pointage fait sur place, ou de coordonnées écrites). */
function pointageLieu_(ctx, p) {
  var lieu = String(p.lieu || '').trim().toUpperCase();
  if (!stations_().some(function (s) { return String(s.code) === lieu; })) throw new UserError('Station inconnue.');
  var lat, lon, source;
  if (p.cid) {
    var r = ptLire_(20000).filter(function (x) { return x.cid === String(p.cid); })[0];
    if (!r || r.lat === '') throw new UserError('Ce pointage n\'a pas de position.');
    lat = Number(r.lat); lon = Number(r.lon); source = 'pointage ' + r.cid + ' (' + r.employe + ', ' + r.date + ' ' + r.heure + ', précision ' + r.precision_m + ' m)';
  } else {
    lat = Number(String(p.lat).replace(',', '.')); lon = Number(String(p.lon).replace(',', '.')); source = 'écrite à la main';
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (!lat && !lon)) throw new UserError('Coordonnées illisibles (ex. 18.5392, -72.3364).');
  }
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = ptLieuxFeuille_(), l = camLignes_(sh, 1), ligne = 0;
    for (var i = 0; i < l.length; i++) if (String(l[i][0]).trim().toUpperCase() === lieu) { ligne = i + 2; break; }
    var v = [[lieu, String(lat), String(lon), ctx.nom, maintenant_(), source]];
    if (ligne) sh.getRange(ligne, 1, 1, PT_LIEUX_ENTETES.length).setValues(v); else sh.appendRow(v[0]);
    journal_(ctx, 'pointage-lieu', lieu + ' ' + lat + ',' + lon + ' — ' + source);
  } finally { lock.releaseLock(); }
  return pointageBureau_({ du: p.du, au: p.au, lieu: p.lieu_filtre || '' });
}
/** Selfie d'un pointage (direction et comptabilité). */
/* m1.66 (propriétaire 02/12/2026) : photo de référence de chaque employé (choisie par la direction parmi ses selfies),
 * pour comparer d'un coup d'œil : le selfie du pointage, la référence et ses derniers selfies. */
var PT_REFS = 'Pointage – références';
var PT_REFS_ENTETES = ['employe_id', 'employe', 'cid', 'fichier_id', 'regle_par', 'regle_le'];
function ptRefsFeuille_() {
  var sh = ss_().getSheetByName(PT_REFS);
  if (!sh) { sh = ss_().insertSheet(PT_REFS); sh.getRange(1, 1, sh.getMaxRows(), PT_REFS_ENTETES.length).setNumberFormat('@'); sh.appendRow(PT_REFS_ENTETES); sh.setFrozenRows(1); }
  return sh;
}
function ptRefs_() {
  var o = {};
  camLignes_(ptRefsFeuille_(), PT_REFS_ENTETES.length).forEach(function (r, i) { if (r[0] && r[3]) o[String(r[0])] = { ligne: i + 2, cid: String(r[2]), fichier_id: String(r[3]), regle_par: String(r[4]), regle_le: r[5] instanceof Date ? phTexte_(r[5]) : String(r[5]) }; });
  return o;
}
function ptImage_(id) {
  try { return 'data:image/jpeg;base64,' + Utilities.base64Encode(DriveApp.getFileById(id).getBlob().getBytes()); } catch (e) { return ''; }
}
/** Selfie d'un pointage (direction et comptabilité), avec la photo de référence et les 3 selfies précédents du même employé. */
function pointagePhoto_(p) {
  var tous = ptLire_(20000), r = null, id = String(p.id || ''), cid = String(p.cid || '');
  for (var i = tous.length - 1; i >= 0; i--) if ((cid && tous[i].cid === cid) || (!cid && id && tous[i].fichier_id === id)) { r = tous[i]; break; }
  if (!r || !r.fichier_id) throw new UserError('Photo introuvable.');
  var rep = { nom: r.employe, photo: ptImage_(r.fichier_id), reference: null, precedents: [] };
  if (!rep.photo) throw new UserError('Photo introuvable dans Drive.');
  if (p.seul) return rep;
  var cle = r.employe_id || r.employe.toLowerCase(), memes = function (x) { return (x.employe_id || x.employe.toLowerCase()) === cle; };
  if (r.employe_id) {
    var ref = ptRefs_()[r.employe_id];
    if (ref) rep.reference = { photo: ptImage_(ref.fichier_id), regle_par: ref.regle_par, regle_le: ref.regle_le, meme: ref.cid === r.cid };
  }
  tous.filter(function (x) { return memes(x) && x.cid !== r.cid && x.fichier_id && x.statut !== 'refusé' && x.pris_le < r.pris_le; }).slice(-3).reverse().forEach(function (x) {
    var ph = ptImage_(x.fichier_id); if (ph) rep.precedents.push({ photo: ph, date: x.date, heure: x.heure, lieu: x.lieu });
  });
  return rep;
}
/** Direction : ce selfie devient la photo de référence de l'employé (fiche RH obligatoire). */
function pointageReference_(ctx, p) {
  var r = ptLire_(20000).filter(function (x) { return x.cid === String(p.cid || ''); })[0];
  if (!r) throw new UserError('Pointage introuvable.');
  if (!r.employe_id) throw new UserError('Ajoutez d\'abord cette personne aux RH (bouton ➕ RH sur la fiche de présence).');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = ptRefsFeuille_(), ex = ptRefs_()[r.employe_id], v = [[r.employe_id, r.employe, r.cid, r.fichier_id, ctx.nom, maintenant_()]];
    if (ex) sh.getRange(ex.ligne, 1, 1, PT_REFS_ENTETES.length).setValues(v); else sh.appendRow(v[0]);
    journal_(ctx, 'pointage-reference', r.employe_id + ' ' + r.employe + ' ← ' + r.cid);
  } finally { lock.releaseLock(); }
  return { ok: true, employe: r.employe };
}
/** m1.65 (propriétaire 02/12/2026) : direction — un nom écrit à la main au pointage (« hors RH ») devient une fiche RH en un geste,
 *  et ses pointages déjà faits sont rattachés à cette fiche. Si une fiche porte déjà ce nom, on la rattache sans en créer une autre. */
function pointageRh_(ctx, p) {
  var nom = String(p.employe || '').replace(/\s+/g, ' ').trim().slice(0, 80), lieu = String(p.affectation || '').trim().slice(0, 20);
  if (nom.length < 2) throw new UserError('Nom manquant.');
  var cle = nom.toLowerCase(), cree = false, id;
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var emp = rhLire_(RHE), ex = emp.filter(function (e) { return e.statut !== 'parti' && String((e.prenom ? e.prenom + ' ' : '') + e.nom).replace(/\s+/g, ' ').trim().toLowerCase() === cle; })[0];
    if (ex) id = ex.id;
    else {
      var parts = nom.split(' ');
      id = rhId_('EMP-', emp); cree = true;
      rhAjouter_(RHE, { id: id, cree_le: maintenant_(), par: ctx.nom, nom: parts.length > 1 ? parts.slice(1).join(' ') : nom, prenom: parts.length > 1 ? parts[0] : '',
        affectation: lieu, statut: 'actif', notes: 'Fiche créée depuis le pointage (nom écrit sur le téléphone).', modifie_le: maintenant_(), modifie_par: ctx.nom });
    }
    var sh = ptFeuille_(), cId = PT_ENTETES.indexOf('employe_id') + 1, n = 0;
    ptLire_(20000).forEach(function (r) { if (!r.employe_id && r.employe.toLowerCase() === cle) { sh.getRange(r.ligne, cId).setValue(id); n++; } });
    journal_(ctx, 'pointage-rh', nom + ' → ' + id + (cree ? ' (nouvelle fiche)' : ' (fiche existante)') + ', ' + n + ' pointage(s) rattaché(s)');
  } finally { lock.releaseLock(); }
  var d = pointageBureau_({ du: p.du, au: p.au, lieu: p.lieu_filtre || '' });
  d.rh_msg = nom + (cree ? ' ajouté(e) aux RH (' + id + ')' : ' rattaché(e) à la fiche RH ' + id) + ' : ' + n + ' pointage(s) relié(s). Le nom sera dans la liste des téléphones à la prochaine synchronisation.';
  return d;
}

/* ---------- m1.67 : comparaison des visages avec Amazon Rekognition (CompareFaces) ----------
 * Propriétés du script (Paramètres du projet › Propriétés du script), mises par le propriétaire :
 *   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (utilisateur IAM « rrd-pointage », droit CompareFaces seulement), AWS_REGION (us-east-1 par défaut).
 * Sans ces clés, rien ne change. Coût : 0,001 USD par comparaison. */
var PT_SEUIL_VISAGE = 90;   // % de ressemblance en dessous duquel la direction doit regarder
function ptAwsCles_() {
  var p = PropertiesService.getScriptProperties(), k = p.getProperty('AWS_ACCESS_KEY_ID'), s = p.getProperty('AWS_SECRET_ACCESS_KEY');
  return k && s ? { k: String(k).trim(), s: String(s).trim(), r: String(p.getProperty('AWS_REGION') || 'us-east-1').trim() } : null;
}
function ptHex_(b) { return b.map(function (x) { var v = (x < 0 ? x + 256 : x).toString(16); return v.length < 2 ? '0' + v : v; }).join(''); }
function ptSha_(s) { return ptHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)); }
function ptHmac_(cle, msg) { return Utilities.computeHmacSha256Signature(Utilities.newBlob(msg).getBytes(), typeof cle === 'string' ? Utilities.newBlob(cle).getBytes() : cle); }
/** Appel signé (AWS Signature V4) à Rekognition. Renvoie l'objet JSON de la réponse, ou lève une erreur. */
function ptAws_(cle, action, corps) {
  var hote = 'rekognition.' + cle.r + '.amazonaws.com', amz = Utilities.formatDate(new Date(), 'UTC', "yyyyMMdd'T'HHmmss'Z'"), jour = amz.slice(0, 8);
  var cible = 'RekognitionService.' + action, type = 'application/x-amz-json-1.1';
  var entetes = 'content-type:' + type + '\nhost:' + hote + '\nx-amz-date:' + amz + '\nx-amz-target:' + cible + '\n', signes = 'content-type;host;x-amz-date;x-amz-target';
  var requete = ['POST', '/', '', entetes, signes, ptSha_(corps)].join('\n');
  var portee = jour + '/' + cle.r + '/rekognition/aws4_request';
  var aSigner = ['AWS4-HMAC-SHA256', amz, portee, ptSha_(requete)].join('\n');
  var k = ptHmac_('AWS4' + cle.s, jour); k = ptHmac_(k, cle.r); k = ptHmac_(k, 'rekognition'); k = ptHmac_(k, 'aws4_request');
  var rep = UrlFetchApp.fetch('https://' + hote + '/', { method: 'post', contentType: type, payload: Utilities.newBlob(corps).getBytes(), muteHttpExceptions: true,
    headers: { 'X-Amz-Date': amz, 'X-Amz-Target': cible, 'Authorization': 'AWS4-HMAC-SHA256 Credential=' + cle.k + '/' + portee + ', SignedHeaders=' + signes + ', Signature=' + ptHex_(ptHmac_(k, aSigner)) } });
  var txt = rep.getContentText(), o = {};
  try { o = JSON.parse(txt); } catch (e) { }
  if (rep.getResponseCode() !== 200) { var err = new Error('AWS ' + rep.getResponseCode() + ' ' + (o.__type || '') + ' ' + (o.message || o.Message || txt.slice(0, 200))); err.type = String(o.__type || ''); throw err; }
  return o;
}
/** % de ressemblance (0–100) entre la photo de référence de l'employé et ce selfie ; null si pas de clés, pas de référence ou erreur. */
function ptComparer_(employeId, octets) {
  var cle = ptAwsCles_(); if (!cle) return null;
  var ref = ptRefs_()[employeId]; if (!ref) return null;
  try {
    var refOctets = DriveApp.getFileById(ref.fichier_id).getBlob().getBytes();
    var o = ptAws_(cle, 'CompareFaces', JSON.stringify({ SourceImage: { Bytes: Utilities.base64Encode(refOctets) }, TargetImage: { Bytes: Utilities.base64Encode(octets) }, SimilarityThreshold: 0 }));
    var best = 0; (o.FaceMatches || []).forEach(function (m) { if (m.Similarity > best) best = m.Similarity; });
    return Math.round(best);
  } catch (e) {
    if (/InvalidParameter/.test(e.type || e.message)) return 0;   // aucun visage trouvé sur le selfie
    console.error('ptComparer_ : ' + (e && e.message)); return null;
  }
}
/** À lancer une fois depuis l'éditeur (▶ ptTesterAws) après avoir mis les clés : vérifie la connexion sans rien écrire. */
function ptTesterAws() {
  var cle = ptAwsCles_(); if (!cle) { Logger.log('❌ Clés AWS absentes des propriétés du script.'); return; }
  try { ptAws_(cle, 'CompareFaces', JSON.stringify({ SourceImage: { Bytes: '' }, TargetImage: { Bytes: '' } })); Logger.log('Réponse inattendue.'); }
  catch (e) { Logger.log(/InvalidParameter|InvalidImageFormat|Validation/.test(e.message) ? '✅ Connexion AWS OK (clés valides, droit CompareFaces) — ' + e.message.slice(0, 80) : '❌ ' + e.message); }
}
