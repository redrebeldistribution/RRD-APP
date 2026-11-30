/**
 * RRD – Tests de recrutement en ligne (m1.56, propriétaire 30/11/2026).
 * À AJOUTER comme nouveau fichier « Tests » dans le projet Apps Script « RRD – Rapport de fermeture », à côté de « Mobile ».
 *
 * Principe :
 *  - La direction crée un test pour une candidature (application › 👥 RH › Candidatures › 📝 Test). Le serveur fait un lien
 *    personnel https://redrebel.us/test/#JETON, valable 48 heures pour commencer, utilisable une seule fois.
 *  - Les questions arrivent une par une, dans un ordre et avec des variantes tirés au hasard pour chaque candidat ; les choix
 *    sont mélangés. Chaque partie a un minuteur tenu par le serveur ; on ne revient jamais en arrière.
 *  - La page note les signes de triche (sortie de la page, copier-coller, texte inséré d'un coup, capture d'écran, autre
 *    appareil, réponses très rapides) et, si le candidat l'accepte, quelques photos par la caméra.
 *  - Les résultats et les signes de triche s'affichent dans l'application (Candidatures). Les réponses écrites se notent là.
 *
 * Le dépôt est public : AUCUNE question ni bonne réponse n'est dans ce code. Elles sont dans l'onglet privé
 * « RH Tests – Banque » de la feuille privée, rempli depuis l'application (RH › Candidatures › Banque de questions › Importer)
 * avec le fichier privé de la direction. La bonne réponse n'est jamais envoyée à la page du candidat.
 */

var RHT = { nom: 'RH Tests', entetes: ['id', 'cree_le', 'par', 'candidature_id', 'nom', 'poste', 'parties', 'jeton', 'expire_le', 'expire_ms', 'statut',
  'ouvert_le', 'debut_le', 'fin_le', 'appareil', 'navigateur', 'accord', 'plan', 'reponses', 'signaux', 'photos', 'resultat', 'notes_ecrits', 'commentaire', 'note_par', 'note_le'] };
var RHB = { nom: 'RH Tests – Banque', entetes: ['partie', 'groupe', 'id', 'type', 'texte', 'a', 'b', 'c', 'd', 'bonne', 'points', 'inverse', 'alerte', 'domaine', 'critique', 'grille', 'actif'] };

/* Parties du test. « source » = lettre de partie dans la banque. Cq = service client, questions à choix seulement (poste de bureau).
 * seuils = [fort, acceptable] en part du maximum (guide de correction de la direction). */
var TEST_PARTIES = {
  A: { source: 'A', titre: 'Résolution de problèmes', minutes: 20, seuils: [0.75, 0.5] },
  B: { source: 'B', titre: 'Style de travail', minutes: 10 },
  C: { source: 'C', titre: 'Service client', minutes: 25, seuils: [0.8, 0.6] },
  Cq: { source: 'C', titre: 'Service client', minutes: 15, seuils: [0.85, 0.6], sans_ecrit: true },
  D: { source: 'D', titre: 'Marketing', minutes: 30, seuils: [0.77, 0.58] },
  E: { source: 'E', titre: 'Bureau et comptabilité', minutes: 15, seuils: [0.85, 0.6], calculatrice: true },
  F: { source: 'F', titre: 'Gérant de station', minutes: 25, seuils: [0.78, 0.56], calculatrice: true }
};
var TEST_PROFILS = [['Bureau / comptabilité', ['A', 'B', 'E', 'Cq']], ['Service client', ['A', 'B', 'C']], ['Marketing', ['A', 'B', 'D']], ['Gérant(e) de station', ['A', 'B', 'F']]];
var TEST_VALIDITE_H = 48;            // heures pour commencer après la création du lien
var TEST_GRACE_MS = 20000;           // délai réseau accepté après la fin du minuteur
var TEST_MARGE_TOTALE_MIN = 60;      // pauses permises entre les parties, en tout
var TEST_PHOTOS_MAX = 8;
var TEST_SIGNAUX_MAX = 250;
var TEST_SIGNAUX = { sortie: 'A quitté la page', coller: 'A essayé de coller du texte', copier: 'A copié du texte', clic_droit: 'Clic droit / appui long', capture: 'Touche de capture d\'écran',
  insertion: 'Texte inséré d\'un coup (pas tapé)', rechargement: 'Page rechargée', redimension: 'Fenêtre réduite (écran partagé ?)', selection: 'A sélectionné le texte d\'une question',
  camera_refusee: 'Caméra refusée', camera_coupee: 'Caméra coupée pendant le test', autre_appareil: 'Ouvert sur un autre appareil', page_rouverte: 'Lien rouvert pendant le test',
  hors_temps: 'Réponse arrivée après la fin du temps', temps_ecoule: 'Temps écoulé avant la fin de la partie' };
var TEST_POIDS = { sortie: 1, coller: 2, copier: 1, clic_droit: 0.5, capture: 2, insertion: 2, rechargement: 1, redimension: 1, selection: 0.5, camera_coupee: 1, autre_appareil: 3, page_rouverte: 0.5 };
var TEST_SITE = 'https://redrebel.us/test/#';

function testJson_(s, d) { try { var v = JSON.parse(String(s || '')); return v === null || v === undefined ? d : v; } catch (e) { return d; } }
function testTexte_(v, max) { return String(v === undefined || v === null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').slice(0, max); }
function testMelange_(l) { l = l.slice(); for (var i = l.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), x = l[i]; l[i] = l[j]; l[j] = x; } return l; }

/* ---------------- Banque de questions (privée) ---------------- */
function testBanque_() {
  var cache = CacheService.getScriptCache(), c = cache.get('banque_tests');
  if (c) { try { return JSON.parse(c); } catch (e) { } }
  var l = rhFeuille_(RHB), lignes = camLignes_(l, RHB.entetes.length).map(function (r) { var o = {}; RHB.entetes.forEach(function (k, j) { o[k] = String(r[j] === null ? '' : r[j]).trim(); }); return o; })
    .filter(function (q) { return q.id && q.partie && !/^(non|no|0|false)$/i.test(q.actif); });
  try { cache.put('banque_tests', JSON.stringify(lignes), 900); } catch (e) { }
  return lignes;
}
function testBanqueEtat_() {
  var n = {}; testBanque_().forEach(function (q) { var k = q.partie + (q.type === 'ecrit' ? '_ecrit' : ''); n[k] = (n[k] || 0) + 1; }); return n;
}
/** Direction : remplace toute la banque par le fichier privé importé dans l'application. */
function rhTestBanque_(ctx, p) {
  var l = p.questions;
  if (!(l instanceof Array) || l.length < 5 || l.length > 1000) throw new UserError('Fichier de questions invalide.');
  var vus = {}, lignes = l.map(function (q, i) {
    var o = {}; RHB.entetes.forEach(function (k) { o[k] = testTexte_(q[k] === undefined ? '' : q[k], k === 'texte' || k === 'grille' ? 3000 : 600).replace(/^\s+|\s+$/g, ''); });
    o.partie = o.partie.toUpperCase(); o.type = o.type || 'choix'; o.groupe = o.groupe || o.id;
    if (!/^[A-Z]$/.test(o.partie) || !o.id || !o.texte || ['choix', 'echelle', 'ecrit'].indexOf(o.type) < 0) throw new UserError('Ligne ' + (i + 1) + ' du fichier : partie, id, type ou texte manquant.');
    if (vus[o.id]) throw new UserError('Ligne ' + (i + 1) + ' : identifiant « ' + o.id + ' » en double.'); vus[o.id] = 1;
    if (o.type === 'choix' && (!o.a || !o.b || ['a', 'b', 'c', 'd'].indexOf(o.bonne.toLowerCase()) < 0 || !o[o.bonne.toLowerCase()])) throw new UserError('Question ' + o.id + ' : choix ou bonne réponse manquants.');
    o.bonne = o.bonne.toLowerCase(); o.points = String(Number(o.points) > 0 ? Number(o.points) : (o.type === 'echelle' ? 0 : 1));
    return RHB.entetes.map(function (k) { var v = o[k]; return /^[=+\-@]/.test(v) ? '’' + v : v; });   // jamais de formule dans la feuille
  });
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var sh = rhFeuille_(RHB);
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
    sh.getRange(2, 1, lignes.length, RHB.entetes.length).setNumberFormat('@').setValues(lignes);
    CacheService.getScriptCache().remove('banque_tests');
    journal_(ctx, 'rh-tests-banque', lignes.length + ' questions importées');
  } finally { lock.releaseLock(); }
  return rhBureau_(ctx);
}

/* ---------------- Création et suivi par la direction ---------------- */
function testsResume_(ctx) {
  var gestion = ctx.role === 'management';
  return rhLire_(RHT).map(function (t) {
    var r = testJson_(t.resultat, {});
    return { id: t.id, candidature_id: t.candidature_id, cree_le: t.cree_le, parties: t.parties, statut: testStatut_(t), expire_le: t.expire_le, debut_le: t.debut_le, fin_le: t.fin_le,
      lien: gestion && ['envoyé', 'en cours'].indexOf(testStatut_(t)) >= 0 ? TEST_SITE + t.jeton : '', score: r.score_txt || '', triche: r.triche || '', a_noter: !!r.a_noter };
  }).reverse();
}
function testStatut_(t) {
  if (t.statut === 'envoyé' && Number(t.expire_ms) && Date.now() > Number(t.expire_ms)) return 'expiré';
  return t.statut;
}
function rhTestCreer_(ctx, p) {
  var codes = (p.parties instanceof Array ? p.parties : []).map(String).filter(function (c, i, l) { return TEST_PARTIES[c] && l.indexOf(c) === i; });
  if (!codes.length) throw new UserError('Choisissez au moins une partie du test.');
  if (codes.indexOf('C') >= 0 && codes.indexOf('Cq') >= 0) codes = codes.filter(function (c) { return c !== 'Cq'; });
  var banque = testBanque_();
  codes.forEach(function (c) { if (!banque.some(function (q) { return q.partie === TEST_PARTIES[c].source; })) throw new UserError('La banque de questions n\'a rien pour la partie « ' + TEST_PARTIES[c].titre + ' ». Importez d\'abord le fichier de questions.'); });
  var test, lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var c = rhLire_(RHC).filter(function (y) { return y.id === String(p.candidature_id || ''); })[0];
    if (!c) throw new UserError('Candidature introuvable.');
    var l = rhLire_(RHT);
    l.filter(function (t) { return t.candidature_id === c.id && t.statut === 'envoyé'; }).forEach(function (t) { t.statut = 'remplacé'; rhEcrire_(RHT, t.ligne, t); });
    var exp = Date.now() + TEST_VALIDITE_H * 3600000;
    test = { id: rhId_('TE-', l), cree_le: maintenant_(), par: ctx.nom, candidature_id: c.id, nom: c.nom, poste: c.poste, parties: codes.join(','), jeton: jetonAleatoire_(),
      expire_le: Utilities.formatDate(new Date(exp), TZ, 'yyyy-MM-dd HH:mm'), expire_ms: String(exp), statut: 'envoyé' };
    rhAjouter_(RHT, test);
    if (['nouvelle', 'présélection'].indexOf(c.statut) >= 0) { c.statut = 'présélection'; c.notes = (c.notes ? c.notes + ' | ' : '') + msgJour_(0) + ' ' + ctx.nom + ' : test en ligne ' + test.id + ' créé'; rhEcrire_(RHC, c.ligne, c); }
    journal_(ctx, 'rh-test', test.id + ' créé pour ' + c.id + ' (' + test.parties + ')');
  } finally { lock.releaseLock(); }
  var d = rhBureau_(ctx);
  d.nouveau_test = { id: test.id, candidature_id: test.candidature_id, lien: TEST_SITE + test.jeton, expire_le: test.expire_le, nom: test.nom, minutes: testMinutes_(codes) };
  return d;
}
function testMinutes_(codes) { return codes.reduce(function (s, c) { return s + TEST_PARTIES[c].minutes; }, 0); }
function rhTestAnnuler_(ctx, p) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var t = rhLire_(RHT).filter(function (y) { return y.id === String(p.id || ''); })[0];
    if (!t) throw new UserError('Test introuvable.');
    if (t.statut === 'terminé') throw new UserError('Ce test est déjà terminé.');
    t.statut = 'annulé'; rhEcrire_(RHT, t.ligne, t); journal_(ctx, 'rh-test', t.id + ' annulé');
  } finally { lock.releaseLock(); }
  return rhBureau_(ctx);
}
/** Détail d'un test pour la direction : questions, réponses du candidat, bonnes réponses, temps, signes de triche. */
function rhTest_(ctx, p) {
  var t = rhLire_(RHT).filter(function (y) { return y.id === String(p.id || ''); })[0];
  if (!t) throw new UserError('Test introuvable.');
  var banque = {}; testBanque_().forEach(function (q) { banque[q.id] = q; });
  var plan = testJson_(t.plan, null), rep = testJson_(t.reponses, {}), notes = testJson_(t.notes_ecrits, {});
  var res = testResultat_(t, plan, rep, notes, banque);
  var parties = plan ? plan.parties.map(function (pa) {
    return { code: pa.code, titre: TEST_PARTIES[pa.code].titre, minutes: TEST_PARTIES[pa.code].minutes, duree_s: pa.debut ? Math.round(((pa.fin || Date.now()) - pa.debut) / 1000) : 0, coupe: !!pa.coupe,
      questions: pa.questions.map(function (qq) {
        var q = banque[qq.id] || { id: qq.id, texte: '(question retirée de la banque)', type: '' }, r = rep[qq.id] || null;
        var o = { id: q.id, type: q.type, texte: q.texte, domaine: q.domaine, critique: estVrai_(q.critique), points: Number(q.points) || 0, ms: r ? r.ms : null };
        if (q.type === 'choix') { o.choix = ['a', 'b', 'c', 'd'].filter(function (k) { return q[k]; }).map(function (k) { return { k: k.toUpperCase(), t: q[k] }; }); o.bonne = q.bonne.toUpperCase(); o.reponse = r && r.r ? r.r.toUpperCase() : ''; o.juste = !!(r && r.r === q.bonne); }
        if (q.type === 'echelle') { o.reponse = r ? r.v : ''; o.inverse = estVrai_(q.inverse); o.alerte = q.alerte; }
        if (q.type === 'ecrit') { o.reponse = r ? r.t : ''; o.grille = q.grille; o.note = notes[q.id] === undefined ? '' : notes[q.id]; o.frappes = r ? r.k : 0; }
        return o;
      }) };
  }) : [];
  var sig = testJson_(t.signaux, []);
  return { id: t.id, candidature_id: t.candidature_id, nom: t.nom, poste: t.poste, statut: testStatut_(t), cree_le: t.cree_le, par: t.par, expire_le: t.expire_le, ouvert_le: t.ouvert_le, debut_le: t.debut_le, fin_le: t.fin_le,
    navigateur: t.navigateur, accord: t.accord, lien: ctx.role === 'management' && ['envoyé', 'en cours'].indexOf(testStatut_(t)) >= 0 ? TEST_SITE + t.jeton : '',
    parties: parties, resultat: res, signaux: sig.map(function (s) { s.libelle = TEST_SIGNAUX[s.type] || s.type; return s; }), libelles: TEST_SIGNAUX,
    nb_photos: testJson_(t.photos, []).length, commentaire: t.commentaire, note_par: t.note_par, note_le: t.note_le, peut_modifier: ctx.role === 'management' };
}
function rhTestNoter_(ctx, p) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var t = rhLire_(RHT).filter(function (y) { return y.id === String(p.id || ''); })[0];
    if (!t) throw new UserError('Test introuvable.');
    var banque = {}; testBanque_().forEach(function (q) { banque[q.id] = q; });
    var notes = testJson_(t.notes_ecrits, {});
    Object.keys(p.notes || {}).forEach(function (qid) {
      var q = banque[qid], v = String(p.notes[qid]).trim();
      if (!q || q.type !== 'ecrit') return;
      if (v === '') { delete notes[qid]; return; }
      var n = Number(v); if (!(n >= 0 && n <= (Number(q.points) || 10))) throw new UserError('Note de ' + qid + ' : entre 0 et ' + (Number(q.points) || 10) + '.');
      notes[qid] = n;
    });
    t.notes_ecrits = JSON.stringify(notes);
    if (p.commentaire !== undefined) t.commentaire = rhT_(p.commentaire, 1000);
    t.note_par = ctx.nom; t.note_le = maintenant_();
    t.resultat = JSON.stringify(testResultat_(t, testJson_(t.plan, null), testJson_(t.reponses, {}), notes, banque));
    rhEcrire_(RHT, t.ligne, t); journal_(ctx, 'rh-test', t.id + ' noté');
  } finally { lock.releaseLock(); }
  return rhTest_(ctx, p);
}
function rhTestPhoto_(p) {
  var t = rhLire_(RHT).filter(function (y) { return y.id === String(p.id || ''); })[0];
  var ph = t ? testJson_(t.photos, []) : [], x = ph[Number(p.n) || 0];
  if (!x) throw new UserError('Pas de photo.');
  var b = DriveApp.getFileById(x.id).getBlob();
  return { le: x.le, moment: x.moment, n: Number(p.n) || 0, total: ph.length, donnees: 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes()) };
}

/* ---------------- Calcul des résultats ---------------- */
function testResultat_(t, plan, rep, notes, banque) {
  var o = { parties: {}, a_noter: false, triche: 'aucun', triche_points: 0, signes: {}, rapides: 0, alertes: [] };
  if (!plan) return o;
  var tot = 0, max = 0;
  plan.parties.forEach(function (pa) {
    var def = TEST_PARTIES[pa.code], r = { titre: def.titre, points: 0, max: 0, max_choix: 0, points_choix: 0, ecrits_a_noter: 0, critiques_ratees: [], sans_reponse: 0, domaines: {}, alertes: [] }, vals = [], sur5 = [];
    pa.questions.forEach(function (qq) {
      var q = banque[qq.id], a = rep[qq.id];
      if (!q) return;
      if (!a) r.sans_reponse++;
      if (q.type === 'choix') {
        var pts = Number(q.points) || 1; r.max += pts; r.max_choix += pts;
        if (a && a.r === q.bonne) { r.points += pts; r.points_choix += pts; if (a.ms < 4000) o.rapides++; }
        else if (estVrai_(q.critique)) r.critiques_ratees.push(q.id);
      } else if (q.type === 'ecrit') {
        var pe = Number(q.points) || 10; r.max += pe;
        if (notes[q.id] === undefined) { if (a && a.t) r.ecrits_a_noter++; } else r.points += Number(notes[q.id]);
        if (a && a.t && a.t.length > 200 && (a.k || 0) < a.t.length / 4) o.alertes.push(q.id + ' : texte de ' + a.t.length + ' caractères pour seulement ' + (a.k || 0) + ' frappes (collé, dicté ou rempli tout seul ?)');
      } else if (q.type === 'echelle' && a) {
        var v = Number(a.v), sc = estVrai_(q.inverse) ? 6 - v : v; vals.push(v);
        if (q.domaine) { var d = r.domaines[q.domaine] = r.domaines[q.domaine] || { s: 0, n: 0 }; d.s += sc; d.n++; }
        var al = String(q.alerte || '').replace(/\s+/g, ''), m = al.match(/^(tous)?(>=|<=|=)(\d)$/);
        if (m) {
          var ok = m[2] === '>=' ? v >= Number(m[3]) : m[2] === '<=' ? v <= Number(m[3]) : v === Number(m[3]);
          if (m[1]) sur5.push(ok); else if (ok) r.alertes.push(q.id + ' = ' + v + ' : ' + q.texte);
        }
      }
    });
    if (def.source === 'B') {
      Object.keys(r.domaines).forEach(function (k) { r.domaines[k] = Math.round(r.domaines[k].s / r.domaines[k].n * 10) / 10; });
      if (sur5.length && sur5.every(function (x) { return x; })) r.alertes.push('Répond « parfait » à toutes les questions pièges : réponses peut-être arrangées pour plaire. Lire ses notes hautes avec prudence.');
      if (vals.length >= 10 && vals.every(function (x) { return x === vals[0]; })) r.alertes.push('Même réponse (' + vals[0] + ') à toutes les phrases.');
      r.niveau = r.alertes.length ? 'à discuter' : 'voir les domaines';
    } else {
      r.ecrits_a_noter && (o.a_noter = true);
      var base = r.ecrits_a_noter ? r.max_choix : r.max, pts = r.ecrits_a_noter ? r.points_choix : r.points;
      r.pct = base ? Math.round(pts / base * 100) : 0;
      r.niveau = !base ? '' : pts / base >= def.seuils[0] ? 'fort' : pts / base >= def.seuils[1] ? 'acceptable' : 'faible';
      if (r.critiques_ratees.length) r.niveau += ' ⚠';
      tot += r.points; max += r.max;
    }
    o.parties[pa.code] = r;
  });
  var sig = testJson_(t.signaux, []), pts = 0;
  sig.forEach(function (s) {
    o.signes[s.type] = (o.signes[s.type] || 0) + 1;
    var w = TEST_POIDS[s.type] || 0; if (s.type === 'sortie' && Number(s.ms) > 10000) w += 1;
    pts += w;
  });
  if (o.rapides >= 3) { pts += 2; o.alertes.push(o.rapides + ' bonnes réponses données en moins de 4 secondes (questions connues à l\'avance ?)'); }
  o.alertes.forEach(function (a) { if (/frappes/.test(a)) pts += 2; });
  o.triche_points = pts; o.triche = pts >= 5 ? 'élevé' : pts >= 2 ? 'à vérifier' : 'aucun';
  o.total = tot; o.max = max;
  o.score_txt = max ? tot + ' / ' + max + (o.a_noter ? ' (écrits à noter)' : '') : (plan.parties.length ? 'style de travail seulement' : '');
  return o;
}

/* ---------------- Page publique du candidat (redrebel.us/test/) ---------------- */
function testPublic_(p) {
  var jeton = String(p.jeton || '');
  if (!/^[A-Za-z0-9]{30,60}$/.test(jeton)) throw new UserError('lien', 'LIEN');
  limitePublic_('test', 4000);
  limitePublic_('t_' + jeton.slice(0, 12), 600);
  var etape = String(p.etape || 'ouvrir');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var t = rhLire_(RHT).filter(function (y) { return y.jeton === jeton; })[0];
    if (!t) throw new UserError('lien', 'LIEN');
    var st = testStatut_(t), now = Date.now(), app = String(p.appareil || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
    if (st === 'annulé' || st === 'remplacé') throw new UserError('annule', 'ANNULE');
    if (st === 'expiré') throw new UserError('expire', 'EXPIRE');
    if (st === 'terminé') return { etat: 'fini', prenom: testPrenom_(t.nom) };
    var plan = testJson_(t.plan, null), rep = testJson_(t.reponses, {}), sig = testJson_(t.signaux, []), change = false;
    var signal = function (type, x) { if (sig.length >= TEST_SIGNAUX_MAX) return; x = x || {}; x.type = type; x.le = Utilities.formatDate(new Date(), TZ, 'HH:mm:ss'); sig.push(x); change = true; };
    (p.signaux instanceof Array ? p.signaux : []).slice(0, 40).forEach(function (s) {
      var ty = String(s && s.type || ''); if (!TEST_SIGNAUX[ty] || ['autre_appareil', 'page_rouverte', 'hors_temps', 'temps_ecoule'].indexOf(ty) >= 0) return;
      signal(ty, { ms: Math.max(0, Math.min(36e5, Number(s.ms) || 0)), partie: plan ? (plan.parties[plan.p] || {}).code || '' : '', q: plan ? plan.q + 1 : '' });
    });
    if (st === 'en cours' && app && t.appareil && app !== t.appareil && !sig.some(function (s) { return s.type === 'autre_appareil' && s.app === app; })) signal('autre_appareil', { app: app });
    if (!t.ouvert_le) { t.ouvert_le = maintenant_(); change = true; }
    var rep_ = null;
    if (etape === 'ouvrir' || etape === 'etat') {
      if (etape === 'ouvrir' && st === 'en cours') signal('page_rouverte');
    } else if (etape === 'commencer') {
      if (st === 'envoyé') {
        if (p.accord !== true) throw new UserError('accord', 'INVALIDE');
        plan = testPlan_(t.parties.split(','));
        t.plan = JSON.stringify(plan); t.statut = 'en cours'; st = 'en cours'; t.debut_le = maintenant_(); t.appareil = app;
        t.navigateur = testTexte_(p.navigateur, 200); t.accord = 'oui ' + maintenant_() + (p.camera ? ' (caméra acceptée)' : ' (sans caméra)');
        if (!p.camera) signal('camera_refusee');
        change = true;
      }
    } else if (etape === 'partie') {
      if (st === 'en cours' && plan) { testAvancer_(plan, now, signal); var pa = plan.parties[plan.p]; if (pa && !pa.debut) { pa.debut = now; change = true; } }
    } else if (etape === 'repondre') {
      if (st === 'en cours' && plan) rep_ = testRepondre_(plan, rep, p, now, signal);
      if (rep_) change = true;
    } else if (etape === 'photo') {
      if (st === 'en cours') {
        var ph = testJson_(t.photos, []);
        if (ph.length < TEST_PHOTOS_MAX && /^data:image\/jpeg;base64,/.test(String(p.image || '')) && String(p.image).length < 400000) {
          var f = rhFichierGarder_(p.image, 'Tests', t.id + ' ' + t.nom + ' photo ' + (ph.length + 1), 'Test ' + t.id + ' — ' + t.nom + ' — photo prise avec son accord');
          if (f[0]) { ph.push({ id: f[0], le: maintenant_(), moment: testTexte_(p.moment, 40) }); t.photos = JSON.stringify(ph); change = true; }
        }
      }
    } else if (etape !== 'signaux') throw new UserError('Action inconnue.');
    var etat;
    if (st === 'envoyé') etat = { etat: 'accueil' };
    else {
      for (var essai = 0; essai < 60; essai++) {
        var av = testAvancer_(plan, now, signal);
        if (av.change) change = true;
        if (av.fini) { t.statut = 'terminé'; t.fin_le = maintenant_(); change = true; etat = { etat: 'fini' }; break; }
        etat = testVue_(plan, now);
        if (etat.change) change = true;
        if (!etat.relancer) break;
      }
    }
    if (change) {
      t.plan = plan ? JSON.stringify(plan) : t.plan; t.reponses = JSON.stringify(rep); t.signaux = JSON.stringify(sig);
      if (t.statut === 'terminé') { var bq = {}; testBanque_().forEach(function (q) { bq[q.id] = q; }); t.resultat = JSON.stringify(testResultat_(t, plan, rep, testJson_(t.notes_ecrits, {}), bq)); }
      rhEcrire_(RHT, t.ligne, t);
    }
    var info = { prenom: testPrenom_(t.nom), poste: t.poste, expire_le: t.expire_le, photos: testJson_(t.photos, []).length, photos_max: TEST_PHOTOS_MAX,
      parties: t.parties.split(',').filter(function (c) { return TEST_PARTIES[c]; }).map(function (c) { return { titre: TEST_PARTIES[c].titre, minutes: TEST_PARTIES[c].minutes }; }) };
    Object.keys(info).forEach(function (k) { etat[k] = info[k]; });
    delete etat.change;
    return etat;
  } finally { lock.releaseLock(); }
}
function testPrenom_(nom) { return String(nom || '').replace(/^’/, '').split(/\s+/)[0].slice(0, 30); }
/** Tire les questions : une par groupe (variantes), ordre mélangé, choix mélangés ; les questions écrites en fin de partie. */
function testPlan_(codes) {
  var banque = testBanque_();
  return { p: 0, q: 0, debut: Date.now(), limite_totale: (testMinutes_(codes) + TEST_MARGE_TOTALE_MIN) * 60000, parties: codes.filter(function (c) { return TEST_PARTIES[c]; }).map(function (c) {
    var def = TEST_PARTIES[c], groupes = {};
    banque.filter(function (q) { return q.partie === def.source && !(def.sans_ecrit && q.type === 'ecrit'); }).forEach(function (q) { (groupes[q.groupe] = groupes[q.groupe] || []).push(q); });
    var choisies = Object.keys(groupes).map(function (g) { var l = groupes[g]; return l[Math.floor(Math.random() * l.length)]; });
    var ecrits = choisies.filter(function (q) { return q.type === 'ecrit'; }), autres = testMelange_(choisies.filter(function (q) { return q.type !== 'ecrit'; }));
    return { code: c, debut: 0, fin: 0, limite: def.minutes * 60000, questions: autres.concat(ecrits).map(function (q) {
      var x = { id: q.id, envoye: 0 };
      if (q.type === 'choix') x.ordre = testMelange_(['a', 'b', 'c', 'd'].filter(function (k) { return q[k]; }));
      return x;
    }) };
  }) };
}
/** Ferme les parties finies ou dont le temps est passé. Renvoie { fini, change }. */
function testAvancer_(plan, now, signal) {
  var change = false;
  if (now > plan.debut + plan.limite_totale) { plan.parties.forEach(function (pa) { if (!pa.fin) { pa.fin = now; pa.coupe = true; } }); plan.p = plan.parties.length; return { fini: true, change: true }; }
  while (plan.p < plan.parties.length) {
    var pa = plan.parties[plan.p];
    if (pa.debut && !pa.fin && plan.q >= pa.questions.length) { pa.fin = now; change = true; }
    if (pa.debut && !pa.fin && now > pa.debut + pa.limite + TEST_GRACE_MS) { pa.fin = pa.debut + pa.limite; pa.coupe = true; change = true; signal('temps_ecoule', { partie: pa.code, q: plan.q + 1 }); }
    if (pa.fin) { plan.p++; plan.q = 0; change = true; continue; }
    break;
  }
  return { fini: plan.p >= plan.parties.length, change: change };
}
/** Ce que la page du candidat doit montrer maintenant (jamais la bonne réponse). */
function testVue_(plan, now) {
  var pa = plan.parties[plan.p], def = TEST_PARTIES[pa.code], n = plan.parties.length;
  var base = { partie: { numero: plan.p + 1, total: n, titre: def.titre, minutes: def.minutes, nb: pa.questions.length, calculatrice: !!def.calculatrice } };
  if (!pa.debut) { base.etat = 'pause'; return base; }
  var qq = pa.questions[plan.q], q = testBanque_().filter(function (x) { return x.id === qq.id; })[0];
  if (!q) { plan.q++; return { relancer: true, change: true }; }   // question retirée de la banque entre-temps : on passe
  if (!qq.envoye) { qq.envoye = now; base.change = true; }
  base.etat = 'question'; base.reste_ms = Math.max(0, pa.debut + pa.limite - now);
  base.question = { n: plan.q, numero: plan.q + 1, type: q.type, texte: q.texte };
  if (q.type === 'choix') base.question.choix = qq.ordre.map(function (k) { return q[k]; });
  return base;
}
function testRepondre_(plan, rep, p, now, signal) {
  testAvancer_(plan, now, signal);
  var pa = plan.parties[plan.p];
  if (!pa || !pa.debut || Number(p.n) !== plan.q) return false;   // double envoi ou page en retard : on renvoie simplement l'état
  if (now > pa.debut + pa.limite + TEST_GRACE_MS) { signal('hors_temps', { partie: pa.code, q: plan.q + 1 }); return true; }
  var qq = pa.questions[plan.q], q = testBanque_().filter(function (x) { return x.id === qq.id; })[0], a = { ms: qq.envoye ? now - qq.envoye : null };
  if (q && p.passer !== true) {   // « Passer » : la question reste sans réponse (0 point)
    if (q.type === 'choix') { var i = Number(p.choix); if (!(i >= 0 && i < qq.ordre.length)) throw new UserError('choix', 'INVALIDE'); a.r = qq.ordre[i]; }
    else if (q.type === 'echelle') { var v = Number(p.valeur); if (!(v >= 1 && v <= 5)) throw new UserError('valeur', 'INVALIDE'); a.v = v; }
    else { a.t = testTexte_(p.texte, 2500).replace(/^\s+|\s+$/g, ''); a.k = Math.max(0, Math.min(100000, Number(p.frappes) || 0)); }
    rep[qq.id] = a;
  }
  plan.q++;
  return true;
}
