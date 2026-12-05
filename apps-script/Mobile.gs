/**
 * RRD – Rapport de fermeture : accès pour l'application Android et le tableau de bord web.
 * À AJOUTER comme nouveau fichier « Mobile » dans le projet Apps Script « RRD – Rapport de fermeture ».
 * Ne modifie aucun autre fichier : réutilise validerRapport, rapportsDuJour_, recuEmploye_, enregistrerPhoto_, etc.
 *
 * Principe :
 *  - Chaque téléphone de station est enregistré UNE fois avec un code d'activation que la direction écrit
 *    dans l'onglet « Appareils » de la feuille privée (colonne code_activation + station + actif = oui).
 *  - Le téléphone reçoit alors un jeton secret ; chaque envoi est vérifié avec ce jeton.
 *  - Mettre actif = non dans « Appareils » coupe immédiatement le téléphone.
 *  - L'application peut préparer le rapport hors connexion ; la référence (ex. ESA-20261125-KXMP) est créée
 *    sur le téléphone et réutilisée à l'envoi : renvoyer le même rapport ne crée jamais de doublon.
 *
 * Installation (une seule fois) : exécuter installerMobile(), puis Déployer › Gérer les déploiements › ✏️ › Nouvelle version.
 */

var MOBILE_VERSION = 'm1.70';
/* m1.67 (propriétaire 02/12/2026) : pointage — comparaison automatique du selfie avec la photo de référence (Amazon Rekognition) quand les clés AWS sont dans les propriétés du script ; sous 90 % → à confirmer. */
/* m1.66 (propriétaire 02/12/2026) : pointage — contrôle « visage présent » fait sur le téléphone (colonne visage) ; photo de référence par employé et comparaison côte à côte au bureau. */
/* m1.65 (propriétaire 02/12/2026) : pointage — un nom « hors RH » devient une fiche RH en un geste depuis l'onglet Pointage (pointageRh_). */
/* m1.64 (propriétaire 02/12/2026) : pointage des employés avec selfie et GPS, sur tous les téléphones de station et de camion (fichier Pointage.gs). */
/* m1.47 (propriétaire 28/11/2026) : transferts de propane entre camions, contrôle des dépôts et bordereaux, rappels automatiques en créole
 * (textes approuvés), page Alertes, demandes de livraison et candidatures du site, RH ; une station peut utiliser la version web (iPhone). */
var TRANSFERTS_SHEET_ID = '1TmjlsDmogSWElqWNmPfON9S-dvouCbEgOHnWl8iPRnA';   // feuille des transferts (onglet « Agents transferts »)
var STATION_FORMATION = 'TST', MAX_APPAREILS_FORMATION = 50;   // les codes de la station de test servent à la formation : plusieurs téléphones avec le même code (propriétaire, 26/11/2026)
/* Pilote des ventes (écran « Vente » du téléphone, propriétaire 28/11/2026) : seulement la station de formation pour l'essai.
 * Brochette s'ajoutera ici, et dans VT_STATIONS_APP de www/vente.js, seulement sur accord séparé du propriétaire. */
var VENTE_PILOTE = ['TST'];
/* m1.46 (propriétaire 28/11/2026) : forfait vendu en ce moment, 1,3 gallon pour 100 HTD, montré comme un bouton dans la caisse.
 * Le montant est celui du forfait (jamais gallons × prix). Pour changer ou retirer un forfait, modifier cette liste. */
var VENTE_FORFAITS = [{ gallons: 1.3, montant: 100 }];
/* m1.45 (propriétaire 28/11/2026) : « chaque fois que quelqu'un entre TST-0001, c'est un code propre, comme le premier jour ».
 * Saisir le code de la station TST note l'heure (propriété TST_DEPUIS). Ensuite, pour TST seulement, tout ce qui est plus ancien est
 * caché : rapports, photos, réponses aux messages, réservoirs enregistrés, jours passés à rattraper. Rien n'est effacé des feuilles. */
var TST_DEPUIS_ = null;
function tstDepuis_() {
  if (TST_DEPUIS_ === null) TST_DEPUIS_ = Number(PropertiesService.getScriptProperties().getProperty('TST_DEPUIS')) || 0;
  return TST_DEPUIS_;
}
function tstMs_(v) {
  if (v instanceof Date) return v.getTime();
  var t = String(v || '').trim().replace('T', ' ').slice(0, 19);
  if (!/^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}:\d{2}$/.test(t)) return 0;
  try { return Utilities.parseDate(t, TZ, 'yyyy-MM-dd H:mm:ss').getTime(); } catch (e) { return 0; }
}
/** Vrai si cette ligne de la station TST date d'avant la dernière saisie du code (donc cachée). Toujours faux pour les autres stations. */
function tstAvant_(station, quand) {
  if (String(station || '').trim().toUpperCase() !== STATION_FORMATION || !tstDepuis_()) return false;
  return !(tstMs_(quand) >= tstDepuis_());
}
var VENTE_ONGLET = 'Ventes (pilote)';
var VENTE_ENTETES = ['cid', 'station', 'date', 'heure', 'gallons', 'paiement', 'client', 'genre', 'vente_signalee', 'motif', 'appareil', 'recu_le', 'note', 'prix_gal', 'montant', 'prix_telephone', 'recu_no', 'reservoir', 'client_tel'];   // m1.41 : prix du bureau, montant, prix vu sur le téléphone, n° de reçu ; m1.42 : réservoir scanné, téléphone du client
/* m1.42 (propriétaire 28/11/2026 : « le scan dans la page vente ») : étiquette du réservoir (QR « RRD:T:000123 », numéro T-000123).
 * Une seule ligne par réservoir : la première vente scannée l'enregistre avec le téléphone du client ; les suivantes ne la changent pas
 * (sauf dernière vente et nombre de ventes). Un réservoir déjà lié à un autre client n'est jamais réécrit : la vente le note pour le bureau. */
var RES_ONGLET = 'Réservoirs (pilote)';
var RES_ENTETES = ['reservoir', 'client_tel', 'client_nom', 'station', 'premier_le', 'derniere_vente', 'ventes', 'source', 'note'];
var MAX_APPAREILS_STATION = 2;   // m1.49 (propriétaire, 29/11/2026) : un code de station = son téléphone + une version web (navigateur), pas plus
var MAX_APPAREILS_ROLE = 5;   // un code DIR ou CPT peut servir sur 5 appareils en même temps (demande du propriétaire, 26/11/2026)
var ROLES_APPAREIL = { DIRECTION: 'management', COMPTA: 'accounting' };   // station = DIRECTION ou COMPTA → téléphone de la direction / comptabilité
/* Contrôles avant d'accepter un rapport (chiffres « visiblement faux »). Réglables ici. */
var CTRL = {
  PLAFOND_MIN: 25000,       // HTG : un montant au-dessus du plafond de la station est signalé (plafond = max(PLAFOND_MIN, 4 × caisse habituelle))
  PLAFOND_FOIS: 4,
  GALLONS_MIN: 150,         // gallons : signalé au-dessus de max(GALLONS_MIN, 3 × gallons habituels)
  GALLONS_FOIS: 3,
  ECART_MIN: 2000,          // HTG : écart de caisse signalé s'il dépasse max(ECART_MIN, ECART_PCT × ventes)
  ECART_PCT: 0.30
};
var JOURS_DIFFERE_MAX = 7;   // une station peut faire un rapport manquant jusqu'à 7 jours en arrière (jamais modifier un rapport déjà envoyé)

var APPAREILS = {
  name: 'Appareils',
  headers: ['code_activation', 'station', 'actif', 'appareil_id', 'jeton', 'modele', 'enregistre_le', 'dernier_contact', 'note', 'nom', 'push', 'msg_vu_le', 'fonctions']
};

/* m1.48 (propriétaire, 29/11/2026) : chaque code de station a ses propres fonctions, cochées par la direction dans « Téléphones »
 * (colonne « fonctions » de l'onglet Appareils, ex. « vente,transferts »). Case vide = comme avant : tout, et la caisse
 * seulement pour les stations de VENTE_PILOTE. Le serveur refuse ce qui n'est pas coché ; le téléphone le cache. */
var FONCTIONS = ['rapport', 'vente', 'transferts', 'bordereaux', 'photos'];
var FONCTIONS_REFUS = { rapport: 'Le rapport de fermeture n\'est pas ouvert', vente: 'La caisse (vente) n\'est pas ouverte', transferts: 'Les transferts ne sont pas ouverts', bordereaux: 'Le bordereau de dépôt n\'est pas ouvert', photos: 'Les photos ne sont pas ouvertes' };
function fonctionsDe_(ligne, stCode) {
  var brut = String(ligne && ligne.fonctions || '').trim();
  if (!brut) return ['rapport', 'transferts', 'bordereaux', 'photos'].concat(VENTE_PILOTE.indexOf(String(stCode)) >= 0 ? ['vente'] : []);
  var l = brut.toLowerCase().split(/[\s,;]+/);
  return FONCTIONS.filter(function (f) { return l.indexOf(f) >= 0; });
}
function aFonction_(app, f) { return !app.role && !!app.station && (app.fonctions || []).indexOf(f) >= 0; }
function exigerFonction_(app, f) {
  if (!aFonction_(app, f)) throw new UserError((FONCTIONS_REFUS[f] || f) + ' pour ce téléphone. Demandez à la direction.', 'FONCTION');
}
/** Stations où au moins un code a la caisse (pilote d'avant + codes cochés « vente »). */
function stationsVente_() {
  var l = VENTE_PILOTE.slice();
  lire_(APPAREILS).forEach(function (a) {
    var st = String(a.station).trim().toUpperCase();
    if (!roleAppareil_(st) && estVrai_(a.actif) && fonctionsDe_(a, st).indexOf('vente') >= 0 && l.indexOf(st) < 0) l.push(st);
  });
  return l;
}

function installerMobile() {
  var ss = ss_();
  var sh = ss.getSheetByName(APPAREILS.name);
  if (!sh) {
    sh = ss.insertSheet(APPAREILS.name);
    sh.appendRow(APPAREILS.headers);
    sh.setFrozenRows(1);
    sh.getRange('A:I').setNumberFormat('@');
  } else {
    var h = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
    APPAREILS.headers.forEach(function (c) { if (h.indexOf(c) < 0) { sh.getRange(1, sh.getLastColumn() + 1).setValue(c); h.push(c); } });
  }
  return 'Onglet « Appareils » prêt. Ajoutez une ligne par téléphone : code_activation (ex. ESA-4821), station (ex. ESA), actif = oui.';
}

/* ============================ Point d'entrée HTTP ============================ */

function doPost(e) {
  var rep;
  try {
    var b = JSON.parse((e && e.postData && e.postData.contents) || '{}'), t0 = Date.now();
    rep = apiMobile_(String(b.action || ''), b);
    var ms = Date.now() - t0;   // m1.56 : les demandes lentes sont notées (Exécutions › Journaux) pour mesurer avant/après
    if (ms > 3000) console.log('lent ' + String(b.action || '') + (b.sous_action ? '/' + b.sous_action : '') + ' ' + ms + ' ms');
  } catch (err) {
    console.error(err && err.stack || err);
    rep = { ok: false, erreur: 'Requête invalide.' };
  }
  return ContentService.createTextOutput(JSON.stringify(rep)).setMimeType(ContentService.MimeType.JSON);
}

function apiMobile_(action, b) {
  try {
    if (action === 'ping') return ok_({ version: MOBILE_VERSION, heure: maintenant_(), reseau: reseauPublic_() });
    if (action === 'enregistrer') { var en = enregistrerAppareil_(b); if (en && typeof en === 'object') en.reseau = reseauPublic_(); return ok_(en); }   // m1.58 : le téléphone apprend son réseau
    if (!liensRrd_() && ['demandeStation', 'honneur', 'demandeLivraison', 'postes', 'candidature'].indexOf(action) >= 0) throw new UserError('Action inconnue.');   // le site redrebel.us ne parle qu'au serveur de RRD
    if (action === 'demandeStation') return ok_(demandeStation_(b.payload || {}));   // formulaire public du site redrebel.us (pas de code)
    if (action === 'honneur') return ok_(honneurPublic_());   // site redrebel.us : équipe et employé(e) du mois confirmés (pas de code)
    if (action === 'demandeLivraison') return ok_(demandeLivraison_(b.payload || {}));   // m1.47 : site, demande de livraison en vrac
    if (action === 'postes') return ok_(postesPublic_());                                // m1.47 : site, offres d'emploi
    if (action === 'candidature') return ok_(candidature_(b.payload || {}));             // m1.47 : site, candidature (CV facultatif)
    var app = appareil_(b.jeton);
    var payload = b.payload || {};
    switch (action) {
      case 'init': var ini = initMobile_(app); ini.reseau = reseauPublic_(); ini.benef = reseau_().benef; try { ini.pause = pausePourTel_(); } catch (ePz) { console.error(ePz && ePz.stack || ePz); } try { var pti = ptInit_(app); if (pti) ini.pt = pti; } catch (ePt) { console.error(ePt && ePt.stack || ePt); } return ok_(ini);   // m1.64 : pointage   // m1.58
      case 'envoyer': return ok_(envoyerMobile_(app, payload));
      case 'photo': return ok_(photoHoraire_(app, payload));
      case 'photos': return ok_(photosStation_(app));
      case 'bordereau': return ok_(bordereau_(app, payload));
      case 'messages': return ok_(messagesStation_(app));
      case 'pushToken': return ok_(pushToken_(app, payload));
      case 'reponse': return ok_(reponseStation_(app, payload));
      case 'camion': return ok_(String(payload.genre) === 'rapport' ? camRapport_(app, payload) : camEnvoyer_(app, payload));
      case 'camSuggestions': return ok_(sugPourCamion_(app));
      case 'chatEntrer': return ok_(chatEntrer_(app, payload));
      case 'chatSignal': return ok_(chatSignal_(app, payload));
      case 'votes': return ok_(votesTel_(app));
      case 'vote': return ok_(vote_(app, payload));
      case 'accordPhoto': return ok_(accordPhoto_(app, payload));
      case 'vente': return ok_(venteMobile_(app, payload));
      case 'magasin': return ok_(magasin_(app, payload));          // m1.50 : téléphone du magasin
      case 'equipement': return ok_(equipement_(app, payload));    // m1.50 : station ou camion (essai : TST et camion test)
      case 'pointer': return ok_(pointer_(app, payload));          // m1.64 : pointage des employés (station ou camion)
      case 'pointageStatuts': return ok_(ptInit_(app));                // m1.69 : décisions du bureau (refus) pour le téléphone
      case 'dir': return ok_(direction_(app, String(b.sous_action || ''), payload));
      default: throw new UserError('Action inconnue.');
    }
  } catch (e) {
    if (e instanceof UserError) return { ok: false, erreur: e.message, code: e.code || '', controles: e.controles || undefined };
    console.error(e && e.stack || e);
    return { ok: false, erreur: 'Erreur du serveur. Le rapport reste sur le téléphone et sera renvoyé.', code: 'SERVEUR' };
  }
}

/* ============================ Appareils ============================ */

function jetonAleatoire_() {
  var L = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
  for (var i = 0; i < 40; i++) s += L.charAt(Math.floor(Math.random() * L.length));
  return s;
}

function enregistrerAppareil_(b) {
  var code = String(b.code || '').trim().toUpperCase();
  if (!code) throw new UserError('Entrez le code d\'activation donné par la direction.');
  // Sans identifiant d'appareil, on ne peut ni réserver un code de station pour un téléphone, ni compter les appareils d'un code partagé.
  if (!String(b.appareil_id || '').split('|').filter(function (x) { return x.trim(); }).length) throw new UserError('Activation impossible : identifiant du téléphone manquant. Fermez l\'application, rouvrez-la et réessayez.', 'CODE');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var ligne = lire_(APPAREILS).filter(function (a) { return String(a.code_activation).trim().toUpperCase() === code; })[0];
    if (!ligne || !estVrai_(ligne.actif)) throw new UserError('Code d\'activation inconnu ou désactivé.', 'CODE');
    // Un code déjà utilisé ne peut resservir que sur le MÊME téléphone (ex. après « Changer de code » pour tester).
    // Les identifiants sont séparés par « | » (identifiant de l'app + identifiant fixe du téléphone) : un seul en commun suffit.
    var role = roleAppareil_(ligne.station);
    if (role === 'management' || role === 'accounting') return enregistrerPartage_(ligne, b, role, code);
    if (role === 'magasin') {   // m1.50 : magasin de Carrefour (téléphone + un navigateur) ; magasin test : plusieurs appareils
      var mg = magDe_(ligne.station);
      if (!mg) throw new UserError('Le magasin de ce code n\'existe pas.', 'CODE');
      var rmg = enregistrerPartage_(ligne, { appareil_id: b.appareil_id, modele: (b.web ? 'WEB ' : '') + String(b.modele || '') }, 'magasin', code, mg === MAG_TEST ? MAX_APPAREILS_FORMATION : MAX_APPAREILS_STATION);
      return { jeton: rmg.jeton, role: 'magasin', nom: MAG_LIEUX[mg], magasin: { code: mg, nom: MAG_LIEUX[mg], test: mg === MAG_TEST } };
    }
    if (role === 'camion') {
      var cam = camDe_(ligne.station);
      if (!cam) throw new UserError('Le camion de ce code n\'existe pas ou est inactif.', 'CODE');
      // m1.49 (propriétaire, 29/11/2026) : les codes camion s'ouvrent aussi dans la version web (téléphone + un navigateur).
      if (cam.code === CAM_TEST) { var rp = enregistrerPartage_(ligne, b, 'camion', code, MAX_APPAREILS_FORMATION); return { jeton: rp.jeton, role: 'camion', nom: cam.nom, camion: { code: cam.code, nom: cam.nom } }; }
    }
    if (String(ligne.station).trim().toUpperCase() === STATION_FORMATION) return enregistrerFormation_(ligne, b, code);
    var apps = appListe_(ligne.appareil_id), envoye = String(b.appareil_id || '').split('|').filter(String);
    var memeTel = apps.some(function (a) { return a.split('|').some(function (x) { return envoye.indexOf(x.trim()) >= 0; }); });
    var dejaJ = String(ligne.jeton || '').trim();
    var st = role ? null : stations_().filter(function (s) { return String(s.code) === String(ligne.station).trim() && estVrai_(s.actif); })[0];
    if (!role && !st) throw new UserError('La station de ce code n\'existe pas ou est inactive.', 'CODE');
    /* m1.49 (propriétaire, 29/11/2026) : un code de station s'ouvre sur son téléphone ET dans un navigateur (version web), avec le même jeton.
       Un seul téléphone et un seul navigateur par code ; « Libérer » dans Téléphones les déconnecte tous les deux. */
    if ((!role || role === 'camion') && dejaJ && (!memeTel || apps.length > 1)) {
      if (!memeTel) {
        var mods = String(ligne.modele || '').split(' || ');
        var estWebM = function (m) { m = String(m || '').trim(); return /^WEB /.test(m) || (!!m && m.indexOf('; wv)') < 0); };
        var dejaWeb = mods.some(estWebM), dejaTel = mods.some(function (m) { return String(m || '').trim() && !estWebM(m); });
        if (b.web && dejaWeb) throw new UserError('Ce code est déjà ouvert dans un autre navigateur. Demandez à la direction de le libérer, ou utilisez le même navigateur.', 'CODE_UTILISE');
        if (!b.web && dejaTel) throw new UserError('Ce code a déjà été utilisé sur un autre téléphone. Demandez un nouveau code à la direction.', 'CODE_UTILISE');
      }
      enregistrerPartage_(ligne, { appareil_id: b.appareil_id, modele: (b.web ? 'WEB ' : '') + String(b.modele || '') }, role || 'station', code, MAX_APPAREILS_STATION);
      if (role === 'camion') return { jeton: dejaJ, role: role, nom: cam.nom, camion: { code: cam.code, nom: cam.nom } };
      return { jeton: dejaJ, station: { code: st.code, nom: st.nom }, fonctions: fonctionsDe_(ligne, st.code) };
    }
    if (dejaJ && !memeTel) throw new UserError('Ce code a déjà été utilisé sur un autre téléphone. Demandez un nouveau code à la direction.', 'CODE_UTILISE');
    // m1.47 (propriétaire, 28/11/2026) : une station peut utiliser la version web si elle doit passer par un iPhone pour un temps (un téléphone par code, comme d'habitude).
    var jeton = jetonAleatoire_();
    majCellule_(APPAREILS, ligne._ligne, 'jeton', jeton);
    majCellule_(APPAREILS, ligne._ligne, 'appareil_id', String(b.appareil_id || '').slice(0, 160));
    majCellule_(APPAREILS, ligne._ligne, 'modele', ((b.web && (!role || role === 'camion')) ? 'WEB ' : '') + String(b.modele || '').slice(0, 80));
    majCellule_(APPAREILS, ligne._ligne, 'enregistre_le', maintenant_());
    journal_({ id: 'APP', nom: 'Appareil ' + code }, 'appareil+', role || st.code);
    if (role === 'camion') return { jeton: jeton, role: role, nom: cam.nom, camion: { code: cam.code, nom: cam.nom } };
    if (role) return { jeton: jeton, role: role, nom: String(ligne.nom || ligne.note || code) };
    return { jeton: jeton, station: { code: st.code, nom: st.nom }, fonctions: fonctionsDe_(ligne, st.code) };
  } finally { lock.releaseLock(); }
}

/**
 * Codes DIR et CPT : le même code sert sur plusieurs appareils (MAX_APPAREILS_ROLE), sans déconnecter les autres.
 * Tous les appareils du code partagent le même jeton ; « appareil_id » garde la liste des appareils, séparés par « ; »
 * (chaque appareil = ses identifiants séparés par « | »). « Libérer le code » déconnecte tous les appareils d'un coup.
 */
function appListe_(v) { return String(v || '').split(';').map(function (x) { return x.trim(); }).filter(String); }
function enregistrerFormation_(ligne, b, code) {
  var st = stations_().filter(function (s) { return String(s.code) === STATION_FORMATION && estVrai_(s.actif); })[0];
  if (!st) throw new UserError('La station de ce code n\'existe pas ou est inactive.', 'CODE');
  // m1.49 (propriétaire, 29/11/2026) : le code de formation s'ouvre aussi dans la version web, comme les codes de station.
  var r = enregistrerPartage_(ligne, b, 'formation', code, MAX_APPAREILS_FORMATION);
  TST_DEPUIS_ = Date.now(); PropertiesService.getScriptProperties().setProperty('TST_DEPUIS', String(TST_DEPUIS_));   // m1.45 : on repart de zéro
  rapEffOublier_();   // m1.56
  journal_({ id: 'APP', nom: 'Appareil ' + code }, 'formation-zero', maintenant_());
  return { jeton: r.jeton, station: { code: st.code, nom: st.nom }, fonctions: fonctionsDe_(ligne, st.code) };
}
function enregistrerPartage_(ligne, b, role, code, max) {
  max = max || MAX_APPAREILS_ROLE;
  var appareils = appListe_(ligne.appareil_id), modeles = String(ligne.modele || '').split(' || ');   // un modèle par appareil, même ordre
  var envoye = String(b.appareil_id || '').slice(0, 80).split('|').filter(String);
  var deja = String(ligne.jeton || '').trim(), i = -1;
  appareils.forEach(function (a, k) { if (i < 0 && envoye.some(function (x) { return a.split('|').indexOf(x) >= 0; })) i = k; });
  if (envoye.length) {
    if (i < 0) {
      if (deja && appareils.length >= max) throw new UserError('Ce code est déjà utilisé sur ' + max + ' appareils. Demandez à la direction de le libérer ou de créer un autre code.', 'CODE_UTILISE');
      i = appareils.length; appareils.push(envoye.join('|'));
    } else appareils[i] = appareils[i].split('|').concat(envoye).filter(function (x, k, l) { return l.indexOf(x) === k; }).join('|');
    while (modeles.length < appareils.length) modeles.push('');
    modeles[i] = String(b.modele || '').replace(/\|\|/g, '|').slice(0, 80);
  }
  var jeton = deja || jetonAleatoire_();
  if (!deja) majCellule_(APPAREILS, ligne._ligne, 'jeton', jeton);
  majCellule_(APPAREILS, ligne._ligne, 'appareil_id', appareils.join(' ; '));
  majCellule_(APPAREILS, ligne._ligne, 'modele', modeles.slice(0, appareils.length).join(' || '));
  majCellule_(APPAREILS, ligne._ligne, 'enregistre_le', maintenant_());
  journal_({ id: 'APP', nom: 'Appareil ' + code }, 'appareil+', role + ' (' + appareils.length + '/' + max + ')');
  return { jeton: jeton, role: role, nom: String(ligne.nom || ligne.note || code) };
}

/** DIRECTION / COMPTA = tableau de bord ; « TR:CODE » = agent de transfert sans station (transferts seulement). */
function roleAppareil_(station) {
  station = String(station).trim().toUpperCase();
  return ROLES_APPAREIL[station] || (station.indexOf('TR:') === 0 ? 'transferts' : station.indexOf('CAM:') === 0 ? 'camion' : station.indexOf('MAG:') === 0 ? 'magasin' : '');
}

/** Agents de transfert actifs qui ne sont pas des stations du rapport de fermeture : ils reçoivent un code « transferts seulement ». */
function agentsTransfertsSeuls_() {
  if (!liensRrd_()) return [];   // m1.58 : feuille des transferts de RRD
  try {
    var sh = SpreadsheetApp.openById(TRANSFERTS_SHEET_ID).getSheetByName('Agents transferts');
    var st = stations_().map(function (s) { return String(s.code); }), alias = { ARC: 'A32', MAH: 'M83' };
    return sh.getDataRange().getValues().slice(1).filter(function (r) {
      var c = String(r[0]).trim().toUpperCase();
      return c && /^(oui|yes|true|1)$/i.test(String(r[7]).trim()) && st.indexOf(alias[c] || c) < 0;
    }).map(function (r) { return { code: 'TR:' + String(r[0]).trim().toUpperCase(), nom: String(r[1]).trim() + ' (transferts seulement)' }; });
  } catch (e) { return []; }
}

/* m1.56 (préparer 40 stations) : retrouver le téléphone sans relire tout l'onglet « Appareils » à chaque demande.
 * La mémoire garde seulement « jeton → numéro de ligne » ; la ligne elle-même est relue à chaque fois (actif, station, fonctions
 * sont donc toujours à jour). Si la ligne ne porte plus ce jeton (code libéré, lignes déplacées), on relit tout l'onglet comme avant. */
function appLigneRapide_(jeton) {
  try {
    var n = Number(CacheService.getScriptCache().get('jt:' + jeton));
    if (!(n > 1)) return null;
    var sh = sh_(APPAREILS), nc = sh.getLastColumn();
    if (n > sh.getLastRow()) return null;
    var v = sh.getRange(1, 1, 1, nc).getValues()[0].map(String), r = sh.getRange(n, 1, 1, nc).getValues()[0], o = { _ligne: n };
    v.forEach(function (k, j) { o[k] = r[j]; });
    return String(o.jeton) === jeton ? o : null;
  } catch (e) { return null; }
}
function appLigneLente_(jeton) {
  var a = lire_(APPAREILS).filter(function (x) { return String(x.jeton) === jeton; })[0] || null;
  if (a) try { CacheService.getScriptCache().put('jt:' + jeton, String(a._ligne), 21600); } catch (e) { }
  return a;
}
/** « dernier_contact » : écrit au plus une fois toutes les 10 minutes par téléphone (une écriture dans la feuille coûte cher). */
function appContact_(a) {
  try {
    var c = CacheService.getScriptCache(), k = 'dc:' + a._ligne + ':' + String(a.jeton).slice(0, 8);
    if (c.get(k)) return;
    majCellule_(APPAREILS, a._ligne, 'dernier_contact', maintenant_());
    c.put(k, '1', 600);
  } catch (e) { }
}

function appareil_(jeton) {
  jeton = String(jeton || '').trim();
  if (!jeton) throw new UserError('Téléphone pas encore enregistré.', 'NON_ENREGISTRE');
  var a = appLigneRapide_(jeton) || appLigneLente_(jeton);
  if (!a) throw new UserError('Ce téléphone n\'est plus enregistré. Demandez un nouveau code à la direction.', 'NON_ENREGISTRE');
  if (!estVrai_(a.actif)) throw new UserError('Ce téléphone a été désactivé par la direction.', 'DESACTIVE');
  var role = roleAppareil_(a.station);
  var cam = role === 'camion' ? camDe_(a.station) : null;
  if (role === 'camion' && !cam) throw new UserError('Ce camion n\'existe pas ou est inactif.', 'DESACTIVE');
  var mg = role === 'magasin' ? magDe_(a.station) : null;
  if (role === 'magasin' && !mg) throw new UserError('Ce magasin n\'existe pas.', 'DESACTIVE');
  if (role) {
    appContact_(a);
    return { ligne: a, station: null, role: role, camion: cam, magasin: mg, id: 'APP-' + String(a.code_activation), nom: String(a.nom || a.note || a.code_activation), username: 'app' };
  }
  var st = stations_().filter(function (s) { return String(s.code) === String(a.station).trim() && estVrai_(s.actif); })[0];
  if (!st) throw new UserError('Station inactive.', 'DESACTIVE');
  appContact_(a);
  return { ligne: a, station: st, id: 'APP-' + String(a.code_activation), nom: 'Téléphone ' + st.code, fonctions: fonctionsDe_(a, st.code) };
}

/* ============================ Écran de départ ============================ */

function initMobile_(app) {
  if (app.role === 'transferts') return { version: MOBILE_VERSION, mode: 'transferts', utilisateur: { id: app.id, nom: app.nom, role: app.role } };
  if (app.role === 'camion') return camInit_(app);
  if (app.role === 'magasin') return magInit_(app);
  if (app.role) return initDirection_(app);
  var st = app.station, date = dateRapport();
  var tous = rapportsEffectifs_().filter(function (r) { return String(r.station) === st.code && !estAnnule(r); });
  var duJour = function (d) {
    return tous.filter(function (r) { return iso(r.date_rapport) === d; })
      .sort(function (a, b) { return ORDRE_PERIODE[String(a.periode || '')] - ORDRE_PERIODE[String(b.periode || '')]; });
  };
  var prerempliPour = function (d, jour, periode) {
    var prec = periode === 'PM' ? (jour.filter(function (r) { return String(r.periode) === 'AM'; })[0] || null) : null;
    if (!prec) {
      var avant = tous.filter(function (r) { return iso(r.date_rapport) < d; }).sort(function (a, b) {
        var da = iso(a.date_rapport), db = iso(b.date_rapport);
        if (da !== db) return da < db ? -1 : 1;
        return ORDRE_PERIODE[String(a.periode || '')] - ORDRE_PERIODE[String(b.periode || '')];
      });
      prec = avant.length ? avant[avant.length - 1] : null;
    }
    return prec ? { opening_meter: num(prec.closing_meter), starting_cash: num(prec.counted_cash) } : null;
  };
  var jour = duJour(date);
  var base = {
    version: MOBILE_VERSION, devise: CURRENCY, station: { code: st.code, nom: st.nom }, date: date, jours_max: JOURS_DIFFERE_MAX, argent: ARG_STATIONS ? 1 : 0,
    champs: FIELDS, envoyes: jour.map(recuEmploye_), periodes: periodesPossibles(jour), noms_connus: nomsConnus_(st.code)
  };
  base.prerempli = prerempliPour(date, jour, base.periodes[0]);
  base.plafonds = plafonds_(tous);
  base.fonctions = app.fonctions;   // m1.48 : ce que ce téléphone peut faire
  base.equipement = magEquipOuvert_(String(st.code)) ? 1 : 0;   // m1.50 : écran Équipement (essai : TST)
  base.objectif = objPourStation_(String(st.code), date, tous);   // m1.52 : seulement le chiffre du jour (jamais celui du mois)
  base.vente_pilote = aFonction_(app, 'vente') ? 1 : 0;   // le téléphone n'envoie ses ventes que si 1
  if (base.vente_pilote) {   // m1.41 (propriétaire 27/11 : c'est une caisse) : le prix du bureau, pour montrer le total au client et rendre la monnaie
    var pv = prixPour(lire_(SHEETS.PRIX), String(st.code), date);
    base.vente_prix = pv && pv.prix > 0 ? { prix: pv.prix, depuis: pv.date } : null;
    base.vente_forfaits = VENTE_FORFAITS;   // m1.46
    try { base.reservoirs = resVue_(st.code).slice(0, 3000).map(function (r) { return { r: r.reservoir, tel: r.tel, nom: r.nom }; }); } catch (e) { base.reservoirs = []; }   // m1.42
  }
  // Rapports de cette station annulés par le bureau (8 derniers jours) : le téléphone l'affiche et propose de le refaire.
  var limite = Utilities.formatDate(new Date(new Date(date + 'T12:00:00Z').getTime() - 8 * 24 * 3600 * 1000), 'UTC', 'yyyy-MM-dd');
  base.annules = rapportsEffectifs_().filter(function (r) { return String(r.station) === st.code && estAnnule(r) && iso(r.date_rapport) >= limite; })
    .map(function (r) { return { ref: String(r.ref), date: iso(r.date_rapport), periode: String(r.periode || ''), motif: String(r.motif_annulation || '') }; });
  // Les jours passés : ce qui est déjà envoyé (non modifiable par la station) et ce qui manque encore.
  base.jours = [];
  for (var i = 1; i <= JOURS_DIFFERE_MAX; i++) {
    var d = Utilities.formatDate(new Date(new Date(date + 'T12:00:00Z').getTime() - i * 24 * 3600 * 1000), 'UTC', 'yyyy-MM-dd');
    var j = duJour(d), per = periodesPossibles(j);
    base.jours.push({ date: d, envoyes: j.map(function (r) { return { ref: r.ref, periode: String(r.periode || '') }; }), periodes: per,
      prerempli: per.length ? prerempliPour(d, j, per[0]) : null });
  }
  base.bordereaux_attendus = st.code === STATION_FORMATION ? [] : depManquantsStation_(st.code);   // m1.47 : dépôts sans photo de bordereau (sans montant)
  if (st.code === STATION_FORMATION && tstDepuis_()) {   // m1.45 : premier jour, rien à rattraper ; le téléphone vide ce qu'il garde d'avant
    base.jours = [];
    base.tst_depuis = tstDepuis_(); base.tst_depuis_txt = Utilities.formatDate(new Date(tstDepuis_()), TZ, 'yyyy-MM-dd HH:mm:ss');
  }
  return base;
}

/* ============================ Envoi ============================ */

function dateValideMobile_(d) {
  d = String(d || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new UserError('Date du rapport invalide.');
  var auj = dateRapport();
  if (d > auj) throw new UserError('La date du téléphone est en avance. Corrigez l\'heure du téléphone.', 'DATE');
  var min = Utilities.formatDate(new Date(Date.now() - JOURS_DIFFERE_MAX * 24 * 3600 * 1000), TZ, 'yyyy-MM-dd');
  if (d < min) throw new UserError('Rapport trop ancien pour être envoyé par l\'application (plus de ' + JOURS_DIFFERE_MAX + ' jours). Prévenez le bureau.', 'TROP_VIEUX');
  return { date: d, differe: d !== auj };
}

function envoyerMobile_(app, p) {
  if (app.role) throw new UserError('Ce téléphone est celui de la direction : il ne fait pas de rapport de station.');
  exigerFonction_(app, 'rapport');
  var st = app.station;
  var dv = dateValideMobile_(p.date);
  var date = dv.date;
  var arg = argStation_(p);
  if (arg && arg.bureau > 0) {   // l'argent remis au bureau sort de la caisse : il est compté avec les prélèvements dans le rapport et les anciennes feuilles
    var prel = String(p.withdrawals === undefined || p.withdrawals === null ? '' : p.withdrawals).trim(), pn = prel === '' ? '0' : phNombre_(prel);
    if (pn !== '') { p = Object.assign({}, p); p.withdrawals = String(Number(pn) + arg.bureau); }
  }
  var val = validerRapport(p);
  if (val.erreurs.length) throw new UserError(val.erreurs.join('\n'), 'INVALIDE');
  var noms = decouperNoms(p.employes_service);
  if (!noms.length) throw new UserError('Employé(s) de service : écrivez le nom de chaque personne qui a travaillé.', 'INVALIDE');

  var refAttendue = new RegExp('^' + st.code + '-' + date.replace(/-/g, '') + '-[A-Z]{4}$');
  var ref = String(p.ref || '');
  if (!refAttendue.test(ref)) ref = refAleatoire(st.code, date);

  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    // Même rapport renvoyé (coupure pendant l'envoi) : on renvoie le reçu existant, sans doublon.
    var existant = rapportsEffectifs_().filter(function (r) { return String(r.ref) === ref; })[0];
    if (existant) {
      if (String(existant.employe_id) === app.id) return { recu: recuEmploye_(existant), deja: true };
      ref = refAleatoire(st.code, date);   // collision avec une autre référence : on en crée une nouvelle
    }
    var possibles = periodesPossibles(rapportsDuJour_(st.code, date));
    var attendue = String(p.periode === undefined || p.periode === null ? (possibles[0] || '') : p.periode);
    if (possibles.indexOf(attendue) < 0) {
      throw new UserError('Un rapport « ' + (LIBELLE_PERIODE[attendue] || attendue) + ' » existe déjà pour le ' + date.split('-').reverse().join('/') +
        '. Un rapport déjà envoyé ne peut pas être refait ni modifié par la station : seule la direction peut le corriger ou l\'annuler. Ce rapport n\'a pas été enregistré.', 'DEJA');
    }
    var v = val.valeurs;
    var notes = v.notes;
    if (arg) {
      if (v.bank_deposit > 0 && !arg.depot_par) throw new UserError('Dépôt en banque : écrivez le nom de la personne qui a fait le dépôt.', 'INVALIDE');
      if (v.counted_cash > 0 && !arg.caisse_par) throw new UserError('Caisse comptée : écrivez le nom de la personne qui garde la caisse.', 'INVALIDE');
      var ou = [];
      if (arg.bureau > 0) ou.push('remis au bureau ' + arg.bureau + ', reçu par ' + arg.bureau_qui + ' (compté dans les prélèvements)');
      if (v.bank_deposit > 0) ou.push('dépôt fait par ' + arg.depot_par);
      if (v.counted_cash > 0) ou.push('caisse gardée par ' + arg.caisse_par);
      if (ou.length) notes = (notes ? notes + ' ' : '') + '[Argent : ' + ou.join(' ; ') + ']';
    }
    // Chiffres visiblement faux : refusés tant que l'employé n'a pas revérifié et expliqué.
    var ctrls = controles_(st, date, attendue, v);
    var confirmes = [].concat(p.confirme_codes || []).map(String), expl = String(p.explication_controle || '').trim().slice(0, 400);
    var nonConfirmes = ctrls.filter(function (c) { return confirmes.indexOf(c.code) < 0; });
    if (nonConfirmes.length || (ctrls.length && !expl)) {
      var err = new UserError('Chiffres à revérifier :\n• ' + ctrls.map(function (c) { return c.msg; }).join('\n• '), 'VERIF');
      err.controles = ctrls; throw err;
    }
    if (ctrls.length) notes = (notes ? notes + ' ' : '') + '[⚠️ Contrôle : ' + ctrls.map(function (c) { return c.court; }).join(', ') + ' — explication de l\'employé : ' + expl + ']';
    if (p.en_retard) {
      var raison = String(p.raison_retard || '').trim().slice(0, 300);
      if (!raison) throw new UserError('Rapport en retard : écrivez la raison du retard.', 'INVALIDE');
      notes = (notes ? notes + ' ' : '') + '[Rapport en retard : ' + raison + ']';
    }
    if (p.photo && String(p.photo_source || '') === 'galerie') {   // photo du registre prise dans la galerie (propriétaire, 27/11/2026)
      var pg = String(p.photo_galerie || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (pg.length < 3) throw new UserError('Photo du registre choisie dans la galerie : écrivez pourquoi.', 'INVALIDE');
      notes = (notes ? notes + ' ' : '') + '[Photo du registre choisie dans la galerie : ' + pg + ']';
    }
    if (dv.differe) notes = (notes ? notes + ' ' : '') + '[envoyé en différé par l\'application le ' + maintenant_() + ']';
    var photoId = p.photo ? enregistrerPhoto_(p.photo, ref) : '';
    var ligne = ajouter_(SHEETS.RAPPORTS, {
      ref: ref, station: st.code, date_rapport: date, soumis_le: maintenant_(), employe_id: app.id, employe: noms[0], username: 'app',
      opening_meter: v.opening_meter, closing_meter: v.closing_meter, gallons: v.gallons, starting_cash: v.starting_cash, counted_cash: v.counted_cash,
      bank_deposit: v.bank_deposit, other_cash_in: v.other_cash_in, generator_fuel: v.generator_fuel, withdrawals: v.withdrawals,
      other_expenses: v.other_expenses, other_expenses_detail: v.other_expenses_detail, notes: notes, photo_id: photoId,
      transfers_paid: v.transfers_paid, other_cash_in_detail: v.other_cash_in_detail,   // m1.57
      chat_instance: 'app:' + String(app.ligne.code_activation), gas_received: v.gas_received, periode: attendue, employes_service: noms.join(', ')
    });
    journal_(app, 'rapport-app', ref + ' ' + (attendue || 'journée') + (dv.differe ? ' (différé)' : '') + ' (ligne ' + ligne + ')');
    if (arg) try {
      argEntrees_(st.code, st.nom, date, ref, [{ lieu: 'depot', montant: v.bank_deposit, tenu_par: arg.depot_par }, { lieu: 'bureau', montant: arg.bureau, tenu_par: arg.bureau_qui }, { lieu: 'caisse', montant: v.counted_cash, tenu_par: arg.caisse_par }], app.id, '');
    } catch (e) { console.error(e && e.stack || e); }   // le rapport est déjà enregistré : le registre d'argent ne doit pas le faire échouer
    var r = rapportsEffectifs_().filter(function (x) { return String(x.ref) === ref; })[0];
    var reste = periodesPossibles(rapportsDuJour_(st.code, date));
    return { recu: recuEmploye_(r), reste: reste.length ? reste[0] : null };
  } finally { lock.releaseLock(); }
}


/* ============================ Rapports de gestion ============================ */

/** Tous les rapports (corrections appliquées, avec ventes attendues et écart) d'une période jusqu'à 1 an. Les calculs se font sur le téléphone. */
function gestion_(p) {
  var du = iso(p.du || dateRapport()), au = iso(p.au || du);
  if (au < du) throw new UserError('Dates inversées.');
  if ((new Date(au) - new Date(du)) / 86400000 > 366) throw new UserError('Période trop longue (1 an maximum).');
  var prix = lire_(SHEETS.PRIX);
  var rapports = rapportsEffectifs_().filter(function (r) { var d = iso(r.date_rapport); return d >= du && d <= au; }).map(function (r) {
    var o = vueDirection_(r, prix); delete o.photo; return o;
  });
  return { du: du, au: au, aujourdhui: dateRapport(), rapports: rapports,
    stations: stations_().map(function (s) { return { code: String(s.code), nom: String(s.nom), actif: estVrai_(s.actif) }; }) };
}

/* ============================ Contrôles ============================ */

function mediane_(a) { a = a.filter(function (x) { return x > 0; }).sort(function (x, y) { return x - y; }); return a.length ? a[Math.floor(a.length / 2)] : 0; }

/** Plafonds de la station, calculés sur ses 30 derniers rapports (sans prix : rien de secret pour l'employé). */
function plafonds_(rapportsStation) {
  var r = rapportsStation.slice().sort(function (a, b) { return iso(a.date_rapport) < iso(b.date_rapport) ? 1 : -1; }).slice(0, 30);
  var caisse = mediane_(r.map(function (x) { return Math.max(num(x.starting_cash), num(x.counted_cash)); }));
  var gal = mediane_(r.map(function (x) { return num(x.closing_meter) - num(x.opening_meter); }));
  return { montant: Math.round(Math.max(CTRL.PLAFOND_MIN, CTRL.PLAFOND_FOIS * caisse)), gallons: Math.round(Math.max(CTRL.GALLONS_MIN, CTRL.GALLONS_FOIS * gal)) };
}

/** Montants trop grands. La caisse s'accumule tant qu'il n'y a pas de dépôt : le solde initial n'est jamais plafonné
 *  (il est contrôlé par la caisse du rapport précédent) ; caisse comptée et dépôt sont plafonnés à « solde initial + entrées + plafond ». */
function trop_(v, plafond, val) {
  var base = (Number(val('starting_cash')) || 0) + (Number(val('other_cash_in')) || 0);
  return FIELDS.filter(function (x) {
    if (!x.money || x.k === 'starting_cash') return false;
    var lim = (x.k === 'counted_cash' || x.k === 'bank_deposit' || x.k === 'transfers_paid') ? base + plafond : plafond;
    return Number(val(x.k)) > lim;
  });
}

/** Liste des anomalies d'un rapport. Le message pour l'employé ne montre jamais le prix, la caisse attendue ni l'écart. */
function controles_(st, date, periode, v) {
  var tous = rapportsEffectifs_().filter(function (r) { return String(r.station) === st.code && !estAnnule(r); });
  var out = [], pl = plafonds_(tous), f = function (n) { return Number(n).toLocaleString('fr-FR'); };
  var cle = function (d, per) { return d + '|' + ORDRE_PERIODE[String(per || '')]; };
  var moi = cle(date, periode);
  var avant = tous.filter(function (r) { return cle(iso(r.date_rapport), r.periode) < moi; })
    .sort(function (a, b) { return cle(iso(a.date_rapport), a.periode) < cle(iso(b.date_rapport), b.periode) ? 1 : -1; })[0];
  if (avant) {
    var dPrec = iso(avant.date_rapport).split('-').reverse().join('/');
    if (num(avant.closing_meter) !== v.opening_meter) out.push({ code: 'COMPTEUR', court: 'compteur ouverture ≠ fermeture précédente',
      msg: 'Compteur d\'ouverture ' + f(v.opening_meter) + ' : le dernier rapport (' + dPrec + ') a fermé à ' + f(num(avant.closing_meter)) + '. S\'il manque un jour, faites d\'abord le « Rapport manquant ».' });
    if (num(avant.counted_cash) !== v.starting_cash) out.push({ code: 'CAISSE_DEPART', court: 'solde initial ≠ caisse précédente',
      msg: 'Solde initial ' + f(v.starting_cash) + ' : la caisse comptée au dernier rapport (' + dPrec + ') était ' + f(num(avant.counted_cash)) + '.' });
  }
  var gros = trop_(v, pl.montant, function (k) { return v[k]; });
  if (gros.length) out.push({ code: 'MONTANT', court: 'montant trop grand (' + gros.map(function (x) { return x.label; }).join(', ') + ')',
    msg: gros.map(function (x) { return x.label + ' ' + f(v[x.k]); }).join(', ') + ' : montant beaucoup trop grand pour cette station. Un seul montant par case : additionnez les transferts et écrivez le total.' });
  if (v.gallons > pl.gallons) out.push({ code: 'GALLONS', court: v.gallons + ' gal vendus', msg: f(v.gallons) + ' gallons vendus : beaucoup plus que d\'habitude. Vérifiez les deux compteurs.' });
  var prix = prixPour(lire_(SHEETS.PRIX), st.code, date);
  if (prix && !gros.length) {
    var c = calculsDirection(v, prix);
    if (c.ecart !== null && Math.abs(c.ecart) > Math.max(CTRL.ECART_MIN, CTRL.ECART_PCT * c.ventes_attendues)) out.push({ code: 'ECART', court: 'grand écart de caisse',
      msg: 'La caisse comptée ne correspond pas du tout aux gallons vendus et aux montants entrés. Recomptez la caisse et vérifiez chaque case (dépôt, dépenses, transferts, ventes à crédit). Si c\'est juste (ex. vente à crédit), expliquez-le.' });
  }
  return out;
}

/* ============================ Argent : qui le tient, jusqu'à la preuve (m1.28, 27/11/2026) ============================
 * Demande du propriétaire (27/11/2026) : pour les camions et les stations, l'argent de chaque rapport va à l'un de trois endroits —
 * déposé à la banque, remis au bureau, gardé en main — chaque fois avec le nom de la personne qui l'a, et la trace doit être fermée.
 * Onglet « Argent (app) », où rien n'est jamais effacé :
 *   genre « entree »  : une ligne par endroit et par rapport (lieu = depot, bureau, main, ou caisse pour la caisse comptée d'une station) ;
 *   genre « cloture » : quelqu'un du bureau confirme, avec une pièce justificative (photo), que l'argent est bien arrivé
 *                       (mode = recu_bureau ou depot_verifie). Une confirmation peut être partielle : le reste demeure ouvert.
 * Une entrée ne compte que si son rapport existe toujours et n'est pas annulé. La caisse d'une station n'est pas une somme à fermer :
 * elle passe au rapport suivant (solde initial) ; on montre seulement qui la garde d'après le dernier rapport.
 */
var ARG_ONGLET = 'Argent (app)';
var ARG_ENTETES = ['id', 'genre', 'origine', 'origine_nom', 'date', 'rapport', 'lieu', 'montant', 'devise', 'tenu_par', 'pour', 'fichier_id', 'parent', 'mode', 'par', 'le', 'note', 'cid', 'annule'];
var ARG_STATIONS = true;    // stations activées le 27/11/2026 à la demande du propriétaire (« turn on cash box today »)
var ARG_MODES = { depot: ['depot_verifie'], bureau: ['recu_bureau'], main: ['recu_bureau', 'depot_verifie'] };
function argFeuille_() { var sh = camFeuille_(ARG_ONGLET, ARG_ENTETES); camEntetes_(sh, ARG_ENTETES); return sh; }
function argLire_(max) {
  var sh = argFeuille_(), n = sh.getLastRow();
  if (n < 2) return [];
  var from = Math.max(2, n - (max || 10000) + 1);
  return sh.getRange(from, 1, n - from + 1, ARG_ENTETES.length).getValues().map(function (r, i) {
    return { ligne: from + i, id: String(r[0]), genre: String(r[1]), origine: String(r[2]), origine_nom: String(r[3]), date: phJour_(r[4]), rapport: String(r[5]), lieu: String(r[6]), montant: Number(r[7]) || 0, devise: String(r[8]),
      tenu_par: String(r[9] || ''), pour: String(r[10] || ''), fichier_id: String(r[11] || ''), parent: String(r[12] || ''), mode: String(r[13] || ''), par: String(r[14] || ''), le: phTexte_(r[15]), note: String(r[16] || ''), cid: String(r[17] || ''), annule: estVrai_(r[18]) };
  });
}
/** Écrit les entrées d'un rapport (à appeler sous le verrou du script). parts : [{ lieu, montant, tenu_par, pour }] ; les montants nuls sont laissés de côté. */
function argEntrees_(origine, nom, date, rapport, parts, appId, fid) {
  var sh = argFeuille_(), deja = {}, le = maintenant_();
  argLire_(10000).forEach(function (x) { if (x.genre === 'entree') deja[x.cid] = 1; });
  parts.forEach(function (x) {
    var m = Number(x.montant) || 0, cid = rapport + ':' + x.lieu;
    if (!(m > 0) || deja[cid]) return;
    sh.appendRow(['A' + date.replace(/-/g, '').slice(2) + '-' + sh.getLastRow(), 'entree', origine, nom, date, rapport, x.lieu, m, CURRENCY, String(x.tenu_par || '').slice(0, 60), String(x.pour || ''), x.lieu === 'depot' ? (fid || '') : '', '', '', appId, le, '', cid, '']);
  });
}
/** Les entrées valables avec ce qui reste ouvert. */
function argEtat_() {
  var l = argLire_(10000), auj = msgJour_(0), okCam = {}, okSt = {}, ordre = {};
  camRapports_(3000).forEach(function (r) { if (!r.annule) okCam[r.id] = 1; });
  rapportsEffectifs_().forEach(function (r) { if (!estAnnule(r)) { okSt[String(r.ref)] = 1; ordre[String(r.ref)] = iso(r.date_rapport) + '|' + (ORDRE_PERIODE[String(r.periode || '')] || 0) + '|' + String(r.soumis_le || ''); } });
  var regle = {}, clot = {};
  l.forEach(function (x) { if (x.genre === 'cloture' && !x.annule) { regle[x.parent] = Math.round(((regle[x.parent] || 0) + x.montant) * 100) / 100; (clot[x.parent] = clot[x.parent] || []).push(x); } });
  var entrees = l.filter(function (x) { return x.genre === 'entree' && !x.annule && (x.origine.indexOf('CAM:') === 0 ? okCam[x.rapport] : okSt[x.rapport]) && x.origine !== 'CAM:' + CAM_TEST; });
  var derniere = {};   // caisse des stations : seule celle du dernier rapport de chaque station compte
  entrees.forEach(function (x) { if (x.lieu === 'caisse' && (!derniere[x.origine] || (ordre[x.rapport] || '') > (ordre[derniere[x.origine].rapport] || ''))) derniere[x.origine] = x; });
  var jours = function (d) { return Math.max(0, Math.round((new Date(auj + 'T12:00:00Z') - new Date(d + 'T12:00:00Z')) / 864e5)); };
  return { toutes: l, clot: clot,
    caisses: Object.keys(derniere).map(function (k) { var x = derniere[k]; return { origine: x.origine, nom: x.origine_nom, date: x.date, montant: x.montant, tenu_par: x.tenu_par, rapport: x.rapport }; }),
    lignes: entrees.filter(function (x) { return x.lieu !== 'caisse'; }).map(function (x) {
      return { id: x.id, origine: x.origine, nom: x.origine_nom, date: x.date, rapport: x.rapport, lieu: x.lieu, montant: x.montant, devise: x.devise, tenu_par: x.tenu_par, pour: x.pour, fichier: x.fichier_id,
        regle: regle[x.id] || 0, ouvert: Math.round((x.montant - (regle[x.id] || 0)) * 100) / 100, jours: jours(x.date) };
    }) };
}
/** Direction / comptabilité : ce qui est ouvert (par personne), la caisse des stations, et les confirmations des 30 derniers jours. */
function argListe_() {
  var e = argEtat_(), ouverts = e.lignes.filter(function (x) { return x.ouvert > 0; }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1); });
  var tot = { depot: 0, bureau: 0, main: 0 }, pers = {};
  ouverts.forEach(function (x) {
    tot[x.lieu] = Math.round(((tot[x.lieu] || 0) + x.ouvert) * 100) / 100;
    var k = x.tenu_par.toLowerCase(), p = pers[k] = pers[k] || { nom: x.tenu_par, total: 0, lignes: [] };
    p.total = Math.round((p.total + x.ouvert) * 100) / 100; p.lignes.push(x);
  });
  var parId = {}; e.lignes.forEach(function (x) { parId[x.id] = x; });
  var lim = msgJour_(-30), faites = e.toutes.filter(function (x) { return x.genre === 'cloture' && phJour_(x.le) >= lim; }).sort(function (a, b) { return a.le < b.le ? 1 : -1; }).slice(0, 200).map(function (c) {
    var x = parId[c.parent] || {};
    return { id: c.id, parent: c.parent, le: c.le, par: c.par, mode: c.mode, montant: c.montant, note: c.note, fichier: c.fichier_id, annule: c.annule, nom: x.nom || c.origine_nom, date: x.date || c.date, lieu: x.lieu || c.lieu, tenu_par: x.tenu_par || c.tenu_par };
  });
  return { devise: CURRENCY, aujourdhui: msgJour_(0), stations_actives: ARG_STATIONS, totaux: tot, ouverts: ouverts,
    personnes: Object.keys(pers).map(function (k) { return pers[k]; }).sort(function (a, b) { return b.total - a.total; }),
    caisses: e.caisses.sort(function (a, b) { return a.nom < b.nom ? -1 : 1; }), faites: faites };
}
/** Fermer la trace : quelqu'un du bureau confirme, pièce à l'appui, que l'argent est arrivé (au bureau ou à la banque). Toujours avec une pièce. */
function argConfirmer_(ctx, p) {
  var montant = Number(phNombre_(String(p.montant === undefined || p.montant === null ? '' : p.montant).trim()));
  if (!(montant > 0)) throw new UserError('Montant illisible. Écrivez seulement les chiffres.');
  var note = String(p.note || '').trim().slice(0, 200), doc = String(p.doc || ''), m = doc.match(/^data:image\/(jpeg|png);base64,(.+)$/), octets = null;
  if (doc && !m) throw new UserError('Pièce invalide : il faut une photo (image).');
  if (m) { octets = Utilities.base64Decode(m[2]); if (octets.length > 3000000) throw new UserError('Photo de la pièce trop lourde.'); }
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var x = argEtat_().lignes.filter(function (y) { return y.id === String(p.id || ''); })[0];
    if (!x) throw new UserError('Ligne introuvable (rapport annulé ?). Actualisez la page.');
    var mode = String(p.mode || '');
    if ((ARG_MODES[x.lieu] || []).indexOf(mode) < 0) throw new UserError('Choisissez où l\'argent est arrivé.');
    if (montant > x.ouvert) throw new UserError('Il ne reste que ' + x.ouvert + ' ' + devA_(x.devise) + ' à confirmer sur cette ligne.');
    var memePiece = !octets && estVrai_(p.piece_du_rapport) && x.fichier;
    if (!octets && !memePiece) throw new UserError('Ajoutez la pièce justificative : une photo du reçu signé, du bordereau ou du relevé.');
    var fid = memePiece ? x.fichier : '', le = maintenant_(), auj = msgJour_(0);
    if (octets) {
      var f = phDossier_({ code: 'ARGENT', nom: 'Pièces justificatives' }, auj, 'ARG', 'RRD – Argent, pièces justificatives (app, privé)').createFile(Utilities.newBlob(octets, 'image/' + m[1], 'ARGENT_' + x.id + '_' + le.replace(/[^0-9]/g, '') + '.' + (m[1] === 'png' ? 'png' : 'jpg')));
      f.setDescription('Pièce justificative (application RRD) — ' + x.nom + ' — ' + x.date + ' — ' + montant + ' ' + devA_(x.devise) + ' — confirmé par ' + ctx.nom); fid = f.getId();
    }
    var sh = argFeuille_(), id = 'F' + auj.replace(/-/g, '').slice(2) + '-' + sh.getLastRow();
    sh.appendRow([id, 'cloture', x.origine, x.nom, auj, x.rapport, x.lieu, montant, x.devise, x.tenu_par, x.pour, fid, x.id, mode, ctx.nom + ' (' + (ctx.role === 'accounting' ? 'comptabilité' : 'direction') + ')', le, note, id, '']);
    journal_(ctx, 'argent-confirme', x.id + ' ' + x.nom + ' ' + x.date + ' ' + x.lieu + ' ' + montant + ' → ' + mode + (note ? ' : ' + note : ''));
  } finally { lock.releaseLock(); }
  return argListe_();
}
/** La direction annule une confirmation faite par erreur : la ligne reste, marquée, et l'argent redevient ouvert. */
function argAnnuler_(ctx, p) {
  var motif = String(p.motif || '').trim().slice(0, 150);
  if (!motif) throw new UserError('Écrivez la raison.');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var c = argLire_(10000).filter(function (x) { return x.genre === 'cloture' && x.id === String(p.id || ''); })[0];
    if (!c) throw new UserError('Confirmation introuvable.');
    if (c.annule) throw new UserError('Déjà annulée.');
    var sh = argFeuille_();
    sh.getRange(c.ligne, ARG_ENTETES.indexOf('annule') + 1).setValue('oui');
    sh.getRange(c.ligne, ARG_ENTETES.indexOf('note') + 1).setValue((c.note ? c.note + ' ; ' : '') + 'Annulée le ' + maintenant_() + ' par ' + ctx.nom + ' : ' + motif);
    journal_(ctx, 'argent-annule', c.id + ' (' + c.parent + ') : ' + motif);
  } finally { lock.releaseLock(); }
  return argListe_();
}
/** Station (quand ARG_STATIONS est activé) : lit et vérifie les cases « où est l'argent » d'un rapport de fermeture. null = ancien téléphone, rien à tracer. */
function argStation_(p) {
  if (!ARG_STATIONS || !estVrai_(p.argent_v)) return null;
  var mt = function (v, quoi) { var t = String(v === undefined || v === null ? '' : v).trim(); if (t === '' || t === '0') return 0; var x = phNombre_(t); if (x === '') throw new UserError(quoi + ' : montant illisible. Écrivez seulement les chiffres.', 'INVALIDE'); return Number(x); };
  var nom = function (k) { return String(p[k] || '').trim().replace(/\s+/g, ' ').slice(0, 60); };
  var a = { bureau: mt(p.remis_bureau, 'Remis au bureau'), bureau_qui: nom('remis_bureau_a'), depot_par: nom('depot_par'), caisse_par: nom('caisse_par') };
  if (a.bureau > 0 && !a.bureau_qui) throw new UserError('Remis au bureau : écrivez le nom de la personne du bureau qui a reçu l\'argent.', 'INVALIDE');
  return a;
}

/* ============================ Direction / comptabilité ============================ */

function initDirection_(app) {
  return {
    version: MOBILE_VERSION, devise: CURRENCY, mode: 'tableau',
    utilisateur: { id: app.id, nom: app.nom, role: app.role },
    stations: stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) { return { code: s.code, nom: s.nom }; }),
    aujourdhui: dateRapport(),
    champs: [{ k: 'employes_service', label: 'Employé(s) de service', texte: true }].concat(FIELDS)
      .concat([{ k: 'other_cash_in_detail', label: 'Détail autres entrées', texte: true }, { k: 'other_expenses_detail', label: 'Détail autres dépenses', texte: true }, { k: 'notes', label: 'Notes', texte: true }])
  };
}

/** Fonctions du tableau de bord (Code.gs), avec l'identité du téléphone de la direction. */
function direction_(app, sous, p) {
  if (!app.role || app.role === 'transferts' || app.role === 'camion' || app.role === 'magasin') throw new UserError('Accès réservé à la direction.', 'FORBIDDEN');
  var ctx = { id: app.id, nom: app.nom, username: 'app', role: app.role };
  switch (sous) {
    case 'rapports': return listeRapports_(ctx, p);
    case 'gestion': exiger_(ctx, ['management', 'accounting']); return gestion_(p);
    case 'detail': return detailRapport_(ctx, p);
    case 'corriger': return corriger_(ctx, p);
    case 'annuler': return annuler_(ctx, p);
    case 'resume': return resumeJour_(ctx, p);
    case 'prix': return listePrix_(ctx);
    case 'ajouterPrix': return ajouterPrix_(ctx, p);
    case 'appareils': exiger_(ctx, ['management']); return listeAppareils_();
    case 'ajouterAppareil': exiger_(ctx, ['management']); return ajouterAppareil_(ctx, p);
    case 'activerAppareil': exiger_(ctx, ['management']); return activerAppareil_(ctx, p);
    case 'fonctionsAppareil': exiger_(ctx, ['management']); return fonctionsAppareil_(ctx, p);
    case 'libererAppareil': exiger_(ctx, ['management']); return libererAppareil_(ctx, p);
    case 'photosSuivi': exiger_(ctx, ['management', 'accounting']); return photosSuivi_(p);
    case 'photosListe': exiger_(ctx, ['management', 'accounting']); return photosListe_(p);
    case 'photoVoir': exiger_(ctx, ['management', 'accounting']); return photoVoir_(p);
    case 'bordereaux': exiger_(ctx, ['management', 'accounting']); return bordereauxListe_(p);
    case 'messages': exiger_(ctx, ['management', 'accounting']); return messagesListe_();
    case 'messageAjouter': exiger_(ctx, ['management']); return messageAjouter_(ctx, p);
    case 'messageSupprimer': exiger_(ctx, ['management']); return messageSupprimer_(ctx, p);
    case 'stock': exiger_(ctx, ['management', 'accounting']); return stockEstime_();
    case 'magasin': exiger_(ctx, ['management', 'accounting']); return magBureau_(p);
    case 'objectifs': exiger_(ctx, ['management', 'accounting']); return objBureau_(p);
    case 'objectifRegler': exiger_(ctx, ['management']); return objRegler_(ctx, p);
    case 'magasinPhoto': exiger_(ctx, ['management', 'accounting']); return magVoirPhoto_('', p);
    case 'magasinModifier': exiger_(ctx, ['management']); return magDirModifier_(ctx, p);
    case 'magasinAnnuler': exiger_(ctx, ['management']); return magDirAnnuler_(ctx, p);
    case 'magasinValeur': exiger_(ctx, ['management']); return magDirValeur_(ctx, p);
    case 'magasinRetirer': exiger_(ctx, ['management']); return magDirRetirer_(ctx, p);
    case 'stockRegler': exiger_(ctx, ['management']); return stockRegler_(ctx, p);
    case 'camion': exiger_(ctx, ['management', 'accounting']); return camListe_(p);
    case 'camClient': exiger_(ctx, ['management', 'accounting']); return camClient_(ctx, p);
    case 'camReleve': exiger_(ctx, ['management', 'accounting']); return camReleve_(p);
    case 'argent': exiger_(ctx, ['management', 'accounting']); return argListe_();
    case 'argentConfirmer': exiger_(ctx, ['management', 'accounting']); return argConfirmer_(ctx, p);
    case 'argentAnnuler': exiger_(ctx, ['management']); return argAnnuler_(ctx, p);
    case 'livrer': exiger_(ctx, ['management', 'accounting']); return sugListe_(p);
    case 'vracRelier': exiger_(ctx, ['management', 'accounting']); return vracRelier_(ctx, p);
    case 'camAnnuler': exiger_(ctx, ['management']); return camAnnuler_(ctx, p);
    case 'camRapportAnnuler': exiger_(ctx, ['management']); return camRapportAnnuler_(ctx, p);
    case 'demandes': exiger_(ctx, ['management', 'accounting']); return demandesListe_();
    case 'demandeStatut': exiger_(ctx, ['management']); return demandeStatut_(ctx, p);
    case 'honneur': exiger_(ctx, ['management', 'accounting']); return honneurBureau_(p);
    case 'honneurConfirmer': exiger_(ctx, ['management']); return honneurConfirmer_(ctx, p);
    case 'ventes': exiger_(ctx, ['management', 'accounting']); return ventesBureau_(p);
    case 'honneurRetirer': exiger_(ctx, ['management']); return honneurRetirer_(ctx, p);
    case 'alertes': exiger_(ctx, ['management', 'accounting']); return alertes_();
    case 'pauseRegler': exiger_(ctx, ['management']); return pauseRegler_(ctx, p);   // m1.70 : pause (crise de sécurité)
    case 'depots': exiger_(ctx, ['management', 'accounting']); return depControle_(Math.min(60, Math.max(7, Number(p.jours) || 21)));
    case 'camTransfertConfirmer': exiger_(ctx, ['management']); return camTransfertConfirmer_(ctx, p);
    case 'livraisons': exiger_(ctx, ['management', 'accounting']); return livListe_();
    case 'livStatut': exiger_(ctx, ['management']); return livStatut_(ctx, p);
    case 'rh': exiger_(ctx, ['management', 'accounting']); return rhBureau_(ctx);
    case 'rhPoste': exiger_(ctx, ['management']); return rhPoste_(ctx, p);
    case 'rhCandidature': exiger_(ctx, ['management']); return rhCandidature_(ctx, p);
    case 'rhEmbaucher': exiger_(ctx, ['management']); return rhEmbaucher_(ctx, p);
    case 'rhEmploye': exiger_(ctx, ['management']); return rhEmploye_(ctx, p);
    case 'rhEvenement': exiger_(ctx, ['management']); return rhEvenement_(ctx, p);
    case 'rhEvenementAnnuler': exiger_(ctx, ['management']); return rhEvenementAnnuler_(ctx, p);
    case 'rhDossier': exiger_(ctx, ['management', 'accounting']); return rhDossier_(ctx, p);
    case 'rhFichier': exiger_(ctx, ['management', 'accounting']); return rhFichier_(p);
    case 'pointage': exiger_(ctx, ['management', 'accounting']); return pointageBureau_(p);   // m1.64
    case 'pointageDecider': exiger_(ctx, ['management']); return pointageDecider_(ctx, p);
    case 'pointageLieu': exiger_(ctx, ['management']); return pointageLieu_(ctx, p);
    case 'pointageRh': exiger_(ctx, ['management']); return pointageRh_(ctx, p);   // m1.65
    case 'pointageReference': exiger_(ctx, ['management']); return pointageReference_(ctx, p);   // m1.66
    case 'pointagePhoto': exiger_(ctx, ['management', 'accounting']); return pointagePhoto_(p);
    default: throw new UserError('Action inconnue.');
  }
}

function listeAppareils_() {
  var noms = {}; stations_().forEach(function (s) { noms[String(s.code)] = s.nom; });
  noms.DIRECTION = 'Direction'; noms.COMPTA = 'Comptabilité';
  var tr = agentsTransfertsSeuls_(); tr.forEach(function (t) { noms[t.code] = t.nom; });
  var cams = camions_().filter(function (c) { return c.actif; }); cams.forEach(function (c) { noms['CAM:' + c.code] = '🚚 ' + c.nom; });
  Object.keys(MAG_LIEUX).forEach(function (k) { noms['MAG:' + k] = '📦 ' + MAG_LIEUX[k]; });
  var partage = function (st) { st = String(st).trim().toUpperCase(); return !!ROLES_APPAREIL[st] || st === STATION_FORMATION || st === 'CAM:' + CAM_TEST || st.indexOf('MAG:') === 0; };
  var grand = function (st) { st = String(st).trim().toUpperCase(); return st === STATION_FORMATION || st === 'CAM:' + CAM_TEST || st === 'MAG:' + MAG_TEST; };
  return {
    transferts: tr, camions: cams.map(function (c) { return { code: 'CAM:' + c.code, nom: c.nom }; }),
    magasins: Object.keys(MAG_LIEUX).map(function (k) { return { code: 'MAG:' + k, nom: MAG_LIEUX[k] }; }),
    stations: stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) { return { code: s.code, nom: s.nom }; }),
    appareils: lire_(APPAREILS).map(function (a) {
      return { code: String(a.code_activation), station: String(a.station), station_nom: noms[String(a.station).trim()] || String(a.station),
        actif: estVrai_(a.actif), utilise: !!String(a.jeton || '').trim(), enregistre_le: String(a.enregistre_le || ''),
        partage: partage(a.station), nb: appListe_(a.appareil_id).length,
        max: grand(a.station) ? MAX_APPAREILS_FORMATION : String(a.station).trim().toUpperCase().indexOf('MAG:') === 0 ? MAX_APPAREILS_STATION : MAX_APPAREILS_ROLE,
        dernier_contact: String(a.dernier_contact || ''), nom: String(a.nom || ''), push: !!String(a.push || '').trim(),
        fonctions: roleAppareil_(a.station) ? null : fonctionsDe_(a, String(a.station).trim().toUpperCase()), fonctions_choisies: !!String(a.fonctions || '').trim() };
    })
  };
}

function ajouterAppareil_(ctx, p) {
  var station = String(p.station || '').trim().toUpperCase();
  var valides = stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) { return String(s.code); }).concat(['DIRECTION', 'COMPTA'])
    .concat(agentsTransfertsSeuls_().map(function (t) { return t.code; })).concat(camions_().filter(function (c) { return c.actif; }).map(function (c) { return 'CAM:' + c.code; }))
    .concat(Object.keys(MAG_LIEUX).map(function (k) { return 'MAG:' + k; }));
  if (valides.indexOf(station) < 0) throw new UserError('Station inconnue.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var existants = lire_(APPAREILS).map(function (a) { return String(a.code_activation).trim().toUpperCase(); });
    var prefixe = station === 'DIRECTION' ? 'DIR' : station === 'COMPTA' ? 'CPT' : station.indexOf('CAM:') === 0 ? 'CM' + station.slice(4, 5) : station.indexOf('MAG:') === 0 ? 'MAG' : station.replace(/^TR:/, ''), code;
    if (station === 'CAM:' + CAM_TEST && existants.indexOf(CAM_CODE_TEST) < 0) code = CAM_CODE_TEST;   // le code du camion de test, toujours le même
    else if (station === 'MAG:' + MAG_TEST && existants.indexOf(MAG_CODE_TEST) < 0) code = MAG_CODE_TEST;   // m1.50 : le code du magasin test
    else do { code = prefixe + '-' + (1000 + Math.floor(Math.random() * 9000)); } while (existants.indexOf(code) >= 0);
    var fn = roleAppareil_(station) ? '' : fonctionsTexte_(p.fonctions);   // m1.48 : fonctions cochées pour un code de station
    var lg = ajouter_(APPAREILS, { code_activation: code, station: station, actif: 'oui', note: 'créé par ' + ctx.nom + ' le ' + maintenant_(), nom: String(p.nom || '').trim().slice(0, 60) });
    if (fn) majColonne_(APPAREILS, lg, 'fonctions', fn);
    journal_(ctx, 'appareil-code', code + ' → ' + station + (fn ? ' [' + fn + ']' : ''));
  } finally { lock.releaseLock(); }
  var l = listeAppareils_(); l.nouveau = code; return l;
}

/** Libère un code : le téléphone qui l'utilisait est déconnecté, et le code peut être enregistré une fois sur n'importe quel téléphone. */
function libererAppareil_(ctx, p) {
  var a = lire_(APPAREILS).filter(function (x) { return String(x.code_activation) === String(p.code); })[0];
  if (!a) throw new UserError('Code introuvable.');
  if (String(a.code_activation) === ctx.id.replace(/^APP-/, '')) throw new UserError('Vous ne pouvez pas libérer le code de votre propre téléphone.');
  majCellule_(APPAREILS, a._ligne, 'jeton', '');
  majCellule_(APPAREILS, a._ligne, 'appareil_id', '');
  try { if (String(a.push || '')) majCellule_(APPAREILS, a._ligne, 'push', ''); } catch (e) { }
  majCellule_(APPAREILS, a._ligne, 'note', String(a.note || '') + ' | libéré le ' + maintenant_() + ' par ' + ctx.nom);
  journal_(ctx, 'appareil-libere', String(a.code_activation));
  return listeAppareils_();
}

/** m1.48 : fonctions d'un code de station. Au moins une ; toutes cochées = « tout » (la caisse comprise). */
function fonctionsTexte_(l) {
  if (l === undefined || l === null || l === '') return '';
  l = [].concat(l).map(function (x) { return String(x).trim().toLowerCase(); });
  var f = FONCTIONS.filter(function (x) { return l.indexOf(x) >= 0; });
  if (!f.length) throw new UserError('Cochez au moins une fonction pour ce téléphone.');
  return f.join(',');
}
function fonctionsAppareil_(ctx, p) {
  var a = lire_(APPAREILS).filter(function (x) { return String(x.code_activation) === String(p.code); })[0];
  if (!a) throw new UserError('Code introuvable.');
  if (roleAppareil_(a.station)) throw new UserError('Les fonctions se choisissent pour un code de station seulement.');
  var fn = fonctionsTexte_(p.fonctions);
  if (!fn) throw new UserError('Cochez au moins une fonction pour ce téléphone.');
  majColonne_(APPAREILS, a._ligne, 'fonctions', fn);
  journal_(ctx, 'appareil-fonctions', String(a.code_activation) + ' : ' + fn);
  return listeAppareils_();
}

function activerAppareil_(ctx, p) {
  var a = lire_(APPAREILS).filter(function (x) { return String(x.code_activation) === String(p.code); })[0];
  if (!a) throw new UserError('Code introuvable.');
  if (String(a.code_activation) === ctx.id.replace(/^APP-/, '') && !p.actif) throw new UserError('Vous ne pouvez pas désactiver votre propre téléphone.');
  majCellule_(APPAREILS, a._ligne, 'actif', p.actif ? 'oui' : 'non');
  journal_(ctx, p.actif ? 'appareil-on' : 'appareil-off', String(a.code_activation));
  return listeAppareils_();
}

/* ============================ Photos horaires (m1.11, 26/11/2026) ============================
 * Photos horaires : chaque heure (7 h à 16 h) la station prend 3 photos dans l'application
 * (compteur, station, citerne). Les photos vont dans un dossier Drive privé, une ligne par photo dans l'onglet
 * « Photos horaires » de la feuille privée. L'heure retenue est celle du téléphone au moment de la photo
 * (jamais dans le futur) ; l'heure de réception est notée à côté. Rien n'est jamais supprimé ici.
 */
var PH_ONGLET = 'Photos horaires';
var PH_ENTETES = ['date', 'station', 'heure', 'type', 'pris_le', 'recu_le', 'compteur', 'fichier_id', 'appareil', 'cid', 'note'];
var PH_TYPES = ['COMPTEUR', 'STATION', 'CITERNE'];
var PH_LETTRE = { COMPTEUR: 'C', STATION: 'S', CITERNE: 'T' };   // lettres de la grille du tableau de bord
var PH_HEURES = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16];   // heures comptées
var PH_HEURES_VUES = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];   // heures montrées (5 h à 20 h) : une photo prise y est marquée même si l'heure n'est pas comptée (propriétaire, 26/11/2026)
var PH_JAUGES = ['JAUGE_OUV', 'JAUGE_FER'];   // manomètre : ouverture = avant midi, fermeture = à partir de 15 h (règles du 09/11/2026)
var PH_NON_SUIVIES = ['M83', 'LEO'];   // décision du propriétaire (21/11/2026) : Mahotière 83 et Léogâne ne sont pas suivies
var PH_SANS_CITERNE = ['DIQ'];         // décision du propriétaire (23/11/2026) : la citerne n'est pas comptée à Diquini
var PH_MAX_OCTETS = 1500000;

function phFeuille_() {
  var sh = ss_().getSheetByName(PH_ONGLET);
  if (!sh) {
    sh = ss_().insertSheet(PH_ONGLET);
    sh.getRange(1, 1, sh.getMaxRows(), PH_ENTETES.length).setNumberFormat('@');   // texte : les dates et heures restent telles qu'écrites
    sh.appendRow(PH_ENTETES);
    sh.setFrozenRows(1);
  }
  return sh;
}
function phJour_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || '').slice(0, 10); }
function phTexte_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss') : String(v || '').replace(/^(\d{4}-\d{2}-\d{2}) (\d):/, '$1 0$2:'); }
function phLire_(max) {
  var sh = ss_().getSheetByName(PH_ONGLET);
  if (!sh || sh.getLastRow() < 2) return [];
  var n = sh.getLastRow(), from = Math.max(2, n - (max || 3000) + 1);
  return sh.getRange(from, 1, n - from + 1, PH_ENTETES.length).getValues().map(function (r) {
    return { date: phJour_(r[0]), station: String(r[1]), heure: Number(r[2]), type: String(r[3]), pris_le: phTexte_(r[4]), recu_le: phTexte_(r[5]),
      compteur: r[6] === '' || r[6] === null ? '' : String(r[6]), fichier_id: String(r[7]), appareil: String(r[8]), cid: String(r[9]), note: String(r[10] || '') };
  });
}
/** Même règle que les rapports : « 1 788 » ou « 1,788 » = mille sept cent quatre-vingt-huit ; le point est la décimale. '' si illisible. */
function phNombre_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  if (!/^(\d{1,3}([ \u00a0\u202f,]\d{3})+|\d+)(\.\d+)?$/.test(s)) return '';
  return s.replace(/[ \u00a0\u202f,]/g, '');
}
function phTypesDe_(code) { return PH_SANS_CITERNE.indexOf(code) >= 0 ? ['COMPTEUR', 'STATION'] : PH_TYPES; }

/** Dossier Drive privé : « RRD – Photos horaires (app, privé) » / station / mois. */
function phDossier_(st, date, prefixe, nomRacine) {
  prefixe = prefixe || 'PH'; nomRacine = nomReseau_(nomRacine || 'RRD – Photos horaires (app, privé)');
  var props = PropertiesService.getScriptProperties(), mois = date.slice(0, 7), cle = prefixe + '_DOSSIER_' + st.code + '_' + mois;
  var id = props.getProperty(cle);
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  var racine = null, rid = props.getProperty(prefixe + '_RACINE');
  if (rid) { try { racine = DriveApp.getFolderById(rid); } catch (e) { } }
  if (!racine) { racine = DriveApp.createFolder(nomRacine); props.setProperty(prefixe + '_RACINE', racine.getId()); }
  var nom = st.code + ' – ' + st.nom, it = racine.getFoldersByName(nom), ds = it.hasNext() ? it.next() : racine.createFolder(nom);
  var it2 = ds.getFoldersByName(mois), dm = it2.hasNext() ? it2.next() : ds.createFolder(mois);
  props.setProperty(cle, dm.getId());
  return dm;
}

/** Une photo envoyée par le téléphone d'une station. Le même « cid » renvoyé deux fois n'est enregistré qu'une fois. */
function photoHoraire_(app, p) {
  if (app.role || !app.station) throw new UserError('Les photos se font depuis le téléphone de la station.', 'FORBIDDEN');
  exigerFonction_(app, 'photos');
  var st = app.station, type = String(p.type || '').toUpperCase();
  if (PH_TYPES.indexOf(type) < 0 && PH_JAUGES.indexOf(type) < 0) throw new UserError('Type de photo inconnu.');
  var cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) throw new UserError('Photo sans identifiant.');
  var m = String(p.photo || '').match(/^data:image\/jpeg;base64,(.+)$/);
  if (!m) throw new UserError('Photo invalide.');
  var octets = Utilities.base64Decode(m[1]);
  if (octets.length > PH_MAX_OCTETS) throw new UserError('Photo trop lourde.');
  var recu = new Date(), pris = new Date(Number(p.pris_ms) || 0), note = '';
  if (!(pris.getTime() > 0) || pris.getTime() > recu.getTime() + 10 * 60000) {
    note = 'Heure du téléphone refusée (' + (pris.getTime() > 0 ? Utilities.formatDate(pris, TZ, 'yyyy-MM-dd HH:mm') : 'absente') + ') : heure de réception utilisée';
    pris = recu;
  } else if (recu.getTime() - pris.getTime() > 31 * 864e5) throw new UserError('Photo trop ancienne (plus de 31 jours).');
  var date = Utilities.formatDate(pris, TZ, 'yyyy-MM-dd'), heure = Number(Utilities.formatDate(pris, TZ, 'H'));
  var compteur = '', jauge = PH_JAUGES.indexOf(type) >= 0;   // colonne « compteur » : index du compteur, ou niveau du manomètre en %
  if ((type === 'COMPTEUR' || jauge) && p.compteur !== undefined && p.compteur !== null) {
    var c = phNombre_(String(p.compteur).replace(/%/g, ''));
    if (c && (!jauge || Number(c) <= 100)) compteur = c;
    else if (String(p.compteur).trim()) note = (note ? note + ' ; ' : '') + (jauge ? 'Niveau saisi illisible : ' : 'Index saisi illisible : ') + String(p.compteur).slice(0, 30);
  }
  if (type === 'JAUGE_OUV' && heure >= 12) note = (note ? note + ' ; ' : '') + 'Ouverture prise après midi';
  if (type === 'JAUGE_FER' && heure < 15) note = (note ? note + ' ; ' : '') + 'Fermeture prise avant 15 h';
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var sh = phFeuille_(), n = sh.getLastRow();
    if (n > 1) {
      var from = Math.max(2, n - 1999), cids = sh.getRange(from, 10, n - from + 1, 1).getValues();
      for (var i = 0; i < cids.length; i++) if (String(cids[i][0]) === cid) return { recu: true, deja: true, cid: cid, date: date, heure: heure, type: type };
    }
    var nomF = st.code + '_' + date + '_' + Utilities.formatDate(pris, TZ, 'HHmm') + '_' + type + '.jpg';
    var f = phDossier_(st, date).createFile(Utilities.newBlob(octets, 'image/jpeg', nomF));
    f.setDescription('Photo horaire (application RRD) — ' + st.nom + ' — ' + type + ' — ' + cid);
    sh.appendRow([date, st.code, String(heure), type, Utilities.formatDate(pris, TZ, 'yyyy-MM-dd HH:mm:ss'), Utilities.formatDate(recu, TZ, 'yyyy-MM-dd HH:mm:ss'),
      compteur, f.getId(), app.id, cid, note]);
    return { recu: true, cid: cid, date: date, heure: heure, type: type };
  } finally { lock.releaseLock(); }
}

/** Pour le téléphone de la station : ce qui est déjà reçu aujourd'hui (aussi depuis un autre téléphone de la même station). */
function photosStation_(app) {
  if (app.role || !app.station) throw new UserError('Réservé au téléphone de la station.', 'FORBIDDEN');
  var code = String(app.station.code), now = new Date(), date = Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), faits = {};
  phLire_(3000).forEach(function (r) {
    if (r.station !== code || r.date !== date || tstAvant_(code, r.recu_le)) return;
    (faits[r.heure] = faits[r.heure] || []).indexOf(r.type) < 0 && faits[r.heure].push(r.type);
  });
  return { date: date, heure: Number(Utilities.formatDate(now, TZ, 'H')), heures: PH_HEURES, heures_vues: PH_HEURES_VUES, types: phTypesDe_(code), faits: faits, suivie: PH_NON_SUIVIES.indexOf(code) < 0 };
}

/** Bilan d'une journée pour une station : heures sans photo et types manquants (seulement pour les heures déjà passées). */
function phBilanJour_(parHeure, types, date, auj, hMaintenant) {
  var manq = [], typesManq = [], couvertes = 0, echues = 0;
  PH_HEURES.forEach(function (h) {
    var passee = date < auj || (date === auj && hMaintenant > h);
    var la = parHeure[h] || {};
    var nb = PH_TYPES.filter(function (t) { return la[t]; }).length;
    if (nb) couvertes++;
    if (!passee) return;
    echues++;
    if (!nb) { manq.push(h); return; }
    types.forEach(function (t) { if (!la[t]) typesManq.push({ h: h, type: t }); });
  });
  return { manquantes: manq, typesManquants: typesManq, couvertes: couvertes, echues: echues };
}

/** Direction / comptabilité : suivi du jour pour toutes les stations + total du mois. */
function photosSuivi_(p) {
  var now = new Date(), auj = Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), hM = Number(Utilities.formatDate(now, TZ, 'H'));
  var date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? String(p.date) : auj, mois = date.slice(0, 7);
  var lignes = phLire_(15000), idx = {}, premier = {}, jg = {};
  lignes.forEach(function (r) {
    var k = r.station + '|' + r.date;
    if (PH_JAUGES.indexOf(r.type) >= 0) {   // ouverture = la première de la journée ; fermeture = la dernière
      var j = jg[k] = jg[k] || {}, hm = r.pris_le.slice(11, 16);
      if (r.type === 'JAUGE_OUV' && (!j.ouv || hm < j.ouv)) { j.ouv = hm; j.ouvNiveau = r.compteur; }
      if (r.type === 'JAUGE_FER' && (!j.fer || hm > j.fer)) { j.fer = hm; j.ferNiveau = r.compteur; }
    }
    ((idx[k] = idx[k] || {})[r.heure] = idx[k][r.heure] || {})[r.type] = (idx[k][r.heure][r.type] || 0) + 1;
    if (!premier[r.station] || r.date < premier[r.station]) premier[r.station] = r.date;
  });
  var finMois = date < auj ? (auj.slice(0, 7) === mois ? auj : mois + '-31') : auj;
  var out = stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) {
    var code = String(s.code), types = phTypesDe_(code), jour = idx[code + '|' + date] || {};
    var b = phBilanJour_(jour, types, date, auj, hM), grille = {}, nbPhotos = 0;
    PH_HEURES_VUES.forEach(function (h) { grille[h] = PH_TYPES.filter(function (t) { return (jour[h] || {})[t]; }).map(function (t) { return PH_LETTRE[t]; }).join(''); });
    Object.keys(jour).forEach(function (h) { Object.keys(jour[h]).forEach(function (t) { nbPhotos += jour[h][t]; }); });
    // Mois : compté à partir du premier jour où la station a envoyé une photo par l'application.
    var m = { depuis: '', jours: 0, heuresManquantes: 0, typesManquants: 0 };
    if (premier[code] && premier[code].slice(0, 7) <= mois) {
      var d = premier[code] > mois + '-01' ? premier[code] : mois + '-01';
      m.depuis = d;
      while (d <= finMois && d.slice(0, 7) === mois) {
        var bj = phBilanJour_(idx[code + '|' + d] || {}, types, d, auj, hM);
        m.jours++; m.heuresManquantes += bj.manquantes.length; m.typesManquants += bj.typesManquants.length;
        d = Utilities.formatDate(new Date(new Date(d + 'T12:00:00Z').getTime() + 864e5), 'UTC', 'yyyy-MM-dd');
      }
    }
    var j = jg[code + '|' + date] || {};
    var jauge = { ouv: j.ouv || '', ouvOk: !!j.ouv && j.ouv < '12:00', ouvNiveau: j.ouvNiveau || '', fer: j.fer || '', ferOk: !!j.fer && j.fer >= '15:00', ferNiveau: j.ferNiveau || '',
      ouvManque: !(j.ouv && j.ouv < '12:00') && (date < auj || hM >= 12), ferManque: !(j.fer && j.fer >= '15:00') && (date < auj || hM >= 18) };
    return { code: code, nom: String(s.nom), suivie: PH_NON_SUIVIES.indexOf(code) < 0, debut: premier[code] || '', types: types, grille: grille, nbPhotos: nbPhotos, jauge: jauge,
      couvertes: b.couvertes, echues: b.echues, manquantes: b.manquantes, typesManquants: b.typesManquants, mois: m };
  });
  return { date: date, aujourdhui: auj, heures: PH_HEURES_VUES, comptees: PH_HEURES, stations: out };
}

/** Liste des photos d'une station pour un jour. */
function photosListe_(p) {
  var date = String(p.date || ''), code = String(p.station || '');
  var l = phLire_(15000).filter(function (r) { return r.station === code && r.date === date; })
    .sort(function (a, b) { return a.pris_le < b.pris_le ? -1 : 1; })
    .map(function (r) { return { heure: r.heure, type: r.type, pris_le: r.pris_le, recu_le: r.recu_le, compteur: r.compteur, id: r.fichier_id, note: r.note }; });
  return { date: date, station: code, photos: l };
}

/** Renvoie une photo (seulement un fichier listé dans l'onglet « Photos horaires »). */
function photoVoir_(p) {
  var id = String(p.id || '');
  if (!id || !(phLire_(15000).some(function (r) { return r.fichier_id === id; }) || bdLire_(5000).some(function (r) { return r.fichier_id === id; }) || camOps_(8000).some(function (r) { return r.fichier_id === id; }) || argLire_(10000).some(function (r) { return r.fichier_id === id; }) || camRapports_(3000).some(function (r) { return r.fichier_id === id; }))) throw new UserError('Photo introuvable.');
  var f = DriveApp.getFileById(id), b = f.getBlob();
  return { nom: f.getName(), photo: 'data:image/jpeg;base64,' + Utilities.base64Encode(b.getBytes()) };
}

/* ============================ Bordereaux de dépôt (m1.13, 26/11/2026) ============================
 * La station photographie le bordereau (fiche de dépôt, reçu de caisse) et écrit le montant tel qu'il est sur le papier.
 * Une ligne par bordereau dans l'onglet « Bordereaux (app) », photo dans un dossier Drive privé. Rien n'est envoyé aux fournisseurs d'ici.
 */
var BD_ONGLET = 'Bordereaux (app)';
var BD_ENTETES = ['date_depot', 'station', 'montant', 'devise', 'beneficiaire', 'numero', 'note', 'pris_le', 'recu_le', 'fichier_id', 'appareil', 'cid', 'lieu'];   // m1.58 : lieu (où le dépôt est fait), colonne ajoutée à la fin
var BD_BENEF = ['Haiti Propane', 'SODIGAZ', 'Compte Red Rebel', 'Autre'];
var BD_DEVISES = ['HTG', 'USD'];
function bdLire_(max) {
  var sh = ss_().getSheetByName(BD_ONGLET);
  if (!sh || sh.getLastRow() < 2) return [];
  var n = sh.getLastRow(), from = Math.max(2, n - (max || 5000) + 1);
  return sh.getRange(from, 1, n - from + 1, BD_ENTETES.length).getValues().map(function (r) {
    var lieu = String(r[12] || '');   // m1.58 : écrit par la station (Kado) ; montré avec le bénéficiaire partout où le bureau voit le bordereau
    return { date_depot: phJour_(r[0]), station: String(r[1]), montant: Number(r[2]) || 0, devise: String(r[3]), beneficiaire: String(r[4]) + (lieu ? ' — déposé à ' + lieu : ''), lieu: lieu, numero: String(r[5] || ''), note: String(r[6] || ''),
      pris_le: phTexte_(r[7]), recu_le: phTexte_(r[8]), fichier_id: String(r[9]), appareil: String(r[10]), cid: String(r[11]) };
  });
}
function bdTexte_(v, max) {   // texte libre d'une station : une ligne, jamais une formule
  return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[=+\-@]+/, '').trim().slice(0, max);
}
function bordereau_(app, p) {
  if (app.role || !app.station) throw new UserError('Les bordereaux se font depuis le téléphone de la station.', 'FORBIDDEN');
  exigerFonction_(app, 'bordereaux');
  var st = app.station, cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) throw new UserError('Bordereau sans identifiant.');
  var m = String(p.photo || '').match(/^data:image\/jpeg;base64,(.+)$/);
  if (!m) throw new UserError('Photo du bordereau invalide.');
  var octets = Utilities.base64Decode(m[1]);
  if (octets.length > 3000000) throw new UserError('Photo trop lourde.');
  var mt = phNombre_(p.montant);
  if (!mt || !(Number(mt) > 0)) throw new UserError('Montant du bordereau illisible. Écrivez seulement les chiffres.');
  var devise = BD_DEVISES.indexOf(String(p.devise)) >= 0 ? String(p.devise) : 'HTG';
  var benef, lieu = '';
  if (reseau_().benef_libre) {   // m1.58 (Kado) : pour qui et où, écrits par la station
    benef = bdTexte_(p.beneficiaire, 60); lieu = bdTexte_(p.lieu, 80);
    if (!benef) throw new UserError('Écrivez pour qui le dépôt est fait.');
    if (!lieu) throw new UserError('Écrivez où le dépôt est fait (banque, agent, lieu).');
  } else benef = reseau_().benef.indexOf(String(p.beneficiaire)) >= 0 ? String(p.beneficiaire) : 'Autre';
  var recu = new Date(), auj = Utilities.formatDate(recu, TZ, 'yyyy-MM-dd'), pris = new Date(Number(p.pris_ms) || 0);
  if (!(pris.getTime() > 0) || pris.getTime() > recu.getTime() + 10 * 60000) pris = recu;
  var date = String(p.date_depot || ''), note = String(p.note || '').slice(0, 200);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > auj) date = auj;   // jamais dans le futur
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var sh = ss_().getSheetByName(BD_ONGLET);
    if (!sh) { sh = ss_().insertSheet(BD_ONGLET); sh.appendRow(BD_ENTETES); sh.setFrozenRows(1); }
    if (lieu && String(sh.getRange(1, 13).getValue()) !== 'lieu') sh.getRange(1, 13).setValue('lieu');   // m1.58 : en-tête de la nouvelle colonne
    var n = sh.getLastRow();
    if (n > 1) {
      var from = Math.max(2, n - 1999), cids = sh.getRange(from, 12, n - from + 1, 1).getValues();
      for (var i = 0; i < cids.length; i++) if (String(cids[i][0]) === cid) return { recu: true, deja: true, cid: cid };
    }
    var nomF = st.code + '_bordereau_' + date + '_' + mt.replace('.', '-') + devise + '_' + Utilities.formatDate(pris, TZ, 'HHmmss') + '.jpg';
    var f = phDossier_(st, date, 'BD', 'RRD – Bordereaux de dépôt (app, privé)').createFile(Utilities.newBlob(octets, 'image/jpeg', nomF));
    f.setDescription('Bordereau de dépôt (application RRD) — ' + st.nom + ' — ' + mt + ' ' + devise + ' — ' + benef + ' — ' + cid);
    sh.appendRow([date, st.code, Number(mt), devise, benef, String(p.numero || '').slice(0, 40), note, Utilities.formatDate(pris, TZ, 'yyyy-MM-dd HH:mm:ss'),
      Utilities.formatDate(recu, TZ, 'yyyy-MM-dd HH:mm:ss'), f.getId(), app.id, cid].concat(lieu ? [lieu] : []));
    return { recu: true, cid: cid };
  } finally { lock.releaseLock(); }
}
/** Direction / comptabilité : bordereaux reçus entre deux dates de dépôt (7 derniers jours par défaut), avec les totaux par devise. */
function bordereauxListe_(p) {
  var auj = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), ok = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')); };
  var au = ok(p.au) ? String(p.au) : auj, du = ok(p.du) ? String(p.du) : Utilities.formatDate(new Date(new Date(au + 'T12:00:00Z').getTime() - 6 * 864e5), 'UTC', 'yyyy-MM-dd');
  var noms = {}; stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); });
  var totaux = {}, l = bdLire_(5000).filter(function (r) { return r.date_depot >= du && r.date_depot <= au && (!p.station || r.station === String(p.station)); })
    .sort(function (a, b) { return a.date_depot === b.date_depot ? (a.recu_le < b.recu_le ? 1 : -1) : (a.date_depot < b.date_depot ? 1 : -1); });
  l.forEach(function (r) { totaux[r.devise] = (totaux[r.devise] || 0) + r.montant; });
  return { du: du, au: au, aujourdhui: auj, totaux: totaux, bordereaux: l.map(function (r) {
    return { date: r.date_depot, station: r.station, nom: noms[r.station] || r.station, montant: r.montant, devise: r.devise, beneficiaire: r.beneficiaire, numero: r.numero, note: r.note, recu_le: r.recu_le, id: r.fichier_id };
  }) };
}

/** Texte ajouté au résumé du soir (courriel) : photos horaires, manomètre et bordereaux du jour. */
function resumeApp_(date) {
  var t = '', s = photosSuivi_({ date: date }).stations.filter(function (x) { return x.debut && x.debut <= date; });
  if (s.length) {
    t += '\n\n📷 Photos — ' + date.split('-').reverse().join('/') + '\n' + s.map(function (x) {
      var pb = x.jauge.ouvManque || x.jauge.ferManque || (x.suivie && (x.manquantes.length || x.typesManquants.length));
      return (pb ? '⚠️ ' : '✅ ') + x.nom + ' : ' + (x.suivie ? x.manquantes.length + ' heure(s) sans photo' +
        (x.manquantes.length ? ' (' + x.manquantes.map(function (h) { return h + ' h'; }).join(', ') + ')' : '') + ', ' + x.typesManquants.length + ' photo(s) manquante(s) ; ' : '') +
        'manomètre ouverture ' + (x.jauge.ouv ? x.jauge.ouv + (x.jauge.ouvOk ? '' : ' (après midi)') + (x.jauge.ouvNiveau ? ' ' + x.jauge.ouvNiveau + ' %' : '') : 'manquante') +
        ', fermeture ' + (x.jauge.fer ? x.jauge.fer + (x.jauge.ferOk ? '' : ' (avant 15 h)') + (x.jauge.ferNiveau ? ' ' + x.jauge.ferNiveau + ' %' : '') : 'manquante') +
        (x.suivie ? ' — mois : ' + x.mois.heuresManquantes + ' heure(s) sans photo, ' + x.mois.typesManquants + ' photo(s) manquante(s)' : '');
    }).join('\n');
  }
  var noms = {}; stations_().forEach(function (x) { noms[String(x.code)] = String(x.nom); });
  var b = bdLire_(5000).filter(function (r) { return r.recu_le.slice(0, 10) === date; });
  if (b.length) t += '\n\n🧾 Bordereaux reçus le ' + date.split('-').reverse().join('/') + '\n' + b.map(function (r) {
    return '• ' + (noms[r.station] || r.station) + ' : ' + r.montant.toLocaleString('fr-FR') + ' ' + r.devise + ' — ' + r.beneficiaire + (r.numero ? ' — n° ' + r.numero : '') +
      (r.date_depot !== date ? ' — dépôt du ' + r.date_depot.split('-').reverse().join('/') : '');
  }).join('\n');
  try {
    var stk = stockEstime_().stations.filter(function (x) { return x.dernier; });
    if (stk.length) t += '\n\n🛢 Stock estimé (reçu − vendu, d\'après les rapports)\n' + stk.map(function (x) {
      return (x.alerte ? '⚠️ ' : '• ') + x.nom + ' : ' + (x.methode === 'plus_bas' ? 'au moins ' : 'environ ') + x.stock.toLocaleString('fr-FR') + ' gal (' + x.pct + ' %) — rapports jusqu\'au ' +
        x.dernier.split('-').reverse().join('/') + (x.alerte ? ' — à vérifier' : '');
    }).join('\n');
  } catch (e) { console.error(e && e.stack || e); }   // le stock ne doit jamais empêcher le résumé de partir
  try {
    var jr = date, cr = camRapportsVue_(jr, jr, '');
    if (cr.length) t += '\n\n🚚 Camions (' + jr.split('-').reverse().join('/') + ', ' + devA_(CURRENCY) + ')\n' + cr.map(function (x) {
      var k = x.totaux, n = function (v) { return Number(v).toLocaleString('fr-FR'); };
      return '• ' + x.camion_nom + ' : chargé ' + n(k.charge) + ' gal, livré ' + n(k.livre) + ' gal (' + k.nb + ' livraison(s)), reçu ' + n(k.recu + k.paiements) + ', crédit ' + n(k.credit) + ', achats ' + n(k.achats) +
        (k.sans_prix ? ', ' + k.sans_prix + ' livraison(s) sans prix' : '') + (x.fait ? ' — rapport fait : argent ' + n(x.remis) + (x.ou ? ' (' + [x.ou.depose ? 'déposé ' + n(x.ou.depose) + ' par ' + x.ou.depose_par : '', x.ou.bureau ? 'au bureau ' + n(x.ou.bureau) + ' reçu par ' + x.ou.bureau_qui : '', x.ou.main ? 'en main ' + n(x.ou.main) + ' gardé par ' + x.ou.main_qui : ''].filter(String).join(' ; ') + ')' : '') + (x.difference ? ', différence ' + n(x.difference) : '') : ' — ⚠️ rapport du jour pas encore fait');
    }).join('\n');
  } catch (e) { console.error(e && e.stack || e); }   // les camions non plus
  return t;
}

/* ============================ Stock estimé de propane par station (m1.18, 26/11/2026) ============================
 * Stock = propane reçu − propane vendu depuis la dernière fois que la station était à sec (décision du propriétaire, 26/11/2026).
 * Sources, jour par jour : les rapports de l'application (compteur et « gaz reçu ») ; pour les jours sans rapport dans l'application,
 * l'historique de l'Activity Log (« Daily Station Reports » : gallons vendus, gaz acheté ; « Truck Deliveries » : livraisons du camion).
 * Pour les livraisons d'un jour, on garde le plus grand des chiffres connus (rapport, colonne automatique, camion).
 * Sans date « à sec » connue, le calcul part du point le plus bas des rapports depuis STK_DEBUT : c'est alors un minimum.
 * Réglages (taille de la citerne, date « à sec ») : onglet « Stock (réglages) », modifiable par la direction dans le tableau de bord.
 * Rien n'est inventé : si les rapports ne notent pas une livraison, le calcul est faux et l'alerte le dit. */
var STK_ONGLET = 'Stock (réglages)';
var STK_ENTETES = ['station', 'capacite_gal', 'vide_le', 'source', 'modifie_le', 'modifie_par'];
var STK_DEBUT = '2026-06-01';
var STK_DEFAUT = {   // tailles données par le propriétaire le 26/11/2026 ; dates « à sec » trouvées dans l'historique (à confirmer par la direction)
  BRO: [1000, '2026-10-05', 'Historique : aucune vente le 05/10/2026 (à confirmer)'],
  A32: [2000, '2026-08-08', 'Historique : aucune vente le 08/08/2026 (à confirmer)'],
  DED: [1000, '', ''],
  M83: [1000, '', ''],
  LEO: [1000, '', ''],
  DIQ: [1000, '2026-10-04', 'Historique, note du rapport du 04/10/2026 : station à sec à 12 h 06'],
  ESA: [1000, '', '']
};
function stkCode_(nom) {
  var n = String(nom || '').toLowerCase();
  if (/naupi/.test(n)) return '';   // client extérieur
  if (/broch/.test(n)) return 'BRO';
  if (/arcachon/.test(n)) return 'A32';
  if (/ded|d\.e\.d|lamentin|raile|\bray\b/.test(n)) return 'DED';
  if (/mahot|rrd ?83|waney/.test(n)) return 'M83';
  if (/l[ée]og|aka|bon zanmi/.test(n)) return 'LEO';
  if (/diquini/.test(n)) return 'DIQ';
  if (/esans|thor 67/.test(n)) return 'ESA';
  return '';
}
function stkNum_(v) { var n = Number(String(v === null || v === undefined ? '' : v).replace(/[\s\u00a0\u202f,]/g, '')); return isFinite(n) ? n : 0; }
function stkFeuille_() {
  var sh = ss_().getSheetByName(STK_ONGLET);
  if (!sh) {
    sh = ss_().insertSheet(STK_ONGLET); sh.appendRow(STK_ENTETES); sh.setFrozenRows(1); sh.getRange('C:C').setNumberFormat('@');
    Object.keys(STK_DEFAUT).forEach(function (c) { sh.appendRow([c, STK_DEFAUT[c][0], STK_DEFAUT[c][1], STK_DEFAUT[c][2], maintenant_(), 'Claude (historique)']); });
  }
  return sh;
}
function stkReglages_() {
  var sh = stkFeuille_(), o = {};
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r, i) {
    var c = String(r[0]).trim(); if (!c) return;
    o[c] = { ligne: i + 2, capacite: stkNum_(r[1]) || 1000, vide_le: /^\d{4}-\d{2}-\d{2}/.test(phJour_(r[2])) ? phJour_(r[2]) : '', source: String(r[3] || '') };
  });
  return o;
}
/** Historique de l'Activity Log depuis STK_DEBUT : { code: { date: [vendu, recu_rapport, recu_auto, recu_camion] } } (gardé 6 h en mémoire). */
function stkHistorique_() {
  var cache = CacheService.getScriptCache(), c = cache.get('stk_hist_v1');
  if (c) return JSON.parse(c);
  if (!liensRrd_()) return {};   // m1.58 : l'Activity Log est à RRD
  var log = SpreadsheetApp.openById(DSR_ACTIVITY_LOG_ID), tz = log.getSpreadsheetTimeZone(), h = {};
  var jour = function (v) { return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').slice(0, 10); };
  var cas = function (code, d) { var s = h[code] = h[code] || {}; return s[d] = s[d] || [0, 0, 0, 0]; };
  var sh = log.getSheetByName('Daily Station Reports'), n = sh ? sh.getLastRow() : 0;
  if (n > 1) sh.getRange(2, 1, n - 1, 16).getValues().forEach(function (r) {
    var d = jour(r[0]), code = stkCode_(r[1]);
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d < STK_DEBUT) return;
    var x = cas(code, d); x[0] += stkNum_(r[4]); x[1] += stkNum_(r[14]); x[2] = Math.max(x[2], stkNum_(r[15]));
  });
  sh = log.getSheetByName('Truck Deliveries'); n = sh ? sh.getLastRow() : 0;
  if (n > 1) sh.getRange(2, 1, n - 1, 5).getValues().forEach(function (r) {
    var d = jour(r[0]), code = stkCode_(r[3]);
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d < STK_DEBUT) return;
    cas(code, d)[3] += stkNum_(r[4]);
  });
  Object.keys(h).forEach(function (k) { Object.keys(h[k]).forEach(function (d) { h[k][d] = h[k][d].map(function (v) { return Math.round(v * 10) / 10; }); }); });
  try { cache.put('stk_hist_v1', JSON.stringify(h), 21600); } catch (e) { }
  return h;
}
function stockEstime_() {
  var regl = stkReglages_(), hist = stkHistorique_(), app = {}, noms = {};
  stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); });
  rapportsEffectifs_().forEach(function (r) {
    if (estAnnule(r)) return;
    var code = String(r.station), d = iso(r.date_rapport);
    if (!regl[code] || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d < STK_DEBUT) return;
    var x = (app[code] = app[code] || {})[d] = (app[code][d] || [0, 0]);
    var g = num(r.closing_meter) - num(r.opening_meter);
    x[0] += isNaN(g) ? 0 : g; x[1] += stkNum_(r.gas_received);
  });
  var camRecu = {};   // livraisons des camions (application) à un client relié à une station
  try {
    var liens = {}; camClients_().forEach(function (c) { if (c.station) liens[c.id] = c.station; });
    camOps_(8000).forEach(function (o) {
      var stn = liens[o.client_id];
      if (o.annule || o.genre !== 'livraison' || o.camion === CAM_TEST || !stn || !regl[stn]) return;
      (camRecu[stn] = camRecu[stn] || {})[o.date] = ((camRecu[stn] || {})[o.date] || 0) + (Number(o.gallons) || 0);
    });
  } catch (e) { }
  var jauges = {};   // dernier niveau du manomètre tapé dans l'application
  phLire_(3000).forEach(function (r) {
    if (PH_JAUGES.indexOf(r.type) < 0 || !regl[r.station] || !(Number(r.compteur) > 0)) return;
    var j = jauges[r.station];
    if (!j || r.pris_le > j.pris_le) jauges[r.station] = { pris_le: r.pris_le, pct: Number(r.compteur) };
  });
  var out = Object.keys(regl).map(function (code) {
    var g = regl[code], hh = hist[code] || {}, aa = app[code] || {}, cc = camRecu[code] || {}, jours = {};
    Object.keys(hh).forEach(function (d) { jours[d] = 1; }); Object.keys(aa).forEach(function (d) { jours[d] = 1; }); Object.keys(cc).forEach(function (d) { jours[d] = 1; });
    var ds = Object.keys(jours).sort(), serie = ds.map(function (d) {
      var x = hh[d] || [0, 0, 0, 0], a = aa[d];
      return { d: d, vendu: a ? a[0] : x[0], recu: Math.max(a ? a[1] : 0, x[1], x[2], x[3], cc[d] || 0) };
    });
    var methode = g.vide_le ? 'vide' : 'plus_bas', depuis = g.vide_le, cum = 0, mn = 0, mx = 0, recu = 0, vendu = 0;
    if (methode === 'plus_bas') {   // point le plus bas du solde (reçu − vendu) : on suppose la citerne vide ce jour-là
      var c0 = 0, bas = 0; depuis = ds.length ? ds[0] : '';
      serie.forEach(function (x) { c0 += x.recu - x.vendu; if (c0 <= bas) { bas = c0; depuis = x.d; } });
    }
    serie.forEach(function (x) {
      if (x.d <= depuis) return;
      recu += x.recu; vendu += x.vendu; cum += x.recu - x.vendu;
      if (cum < mn) mn = cum; if (cum > mx) mx = cum;
    });
    var alerte = '';
    if (mx > g.capacite + 50) alerte = 'Le calcul dépasse la taille de la citerne : une livraison est peut-être comptée deux fois, ou des ventes manquent.';
    else if (mn < -50) alerte = 'Le calcul passe sous zéro : des livraisons manquent dans les rapports, ou la date « à sec » est à revoir.';
    var j = jauges[code], av = serie.filter(function (x) { return x.vendu > 0; }).slice(-7), vj = 0;   // ventes moyennes des 7 derniers jours avec ventes
    av.forEach(function (x) { vj += x.vendu; });
    return { code: code, nom: noms[code] || code, vente_jour: av.length ? Math.round(vj / av.length) : 0, jours_vente: av.length, capacite: g.capacite, methode: methode, depuis: depuis, source: g.source, recu: Math.round(recu), vendu: Math.round(vendu),
      stock: Math.round(cum), pct: Math.round(100 * cum / g.capacite), alerte: alerte, dernier: ds.length ? ds[ds.length - 1] : '',
      jauge: j ? { le: j.pris_le, pct: j.pct, gal: Math.round(j.pct * g.capacite / 100) } : null };
  });
  return { calcule_le: maintenant_(), stations: out };
}
function stockRegler_(ctx, p) {
  var regl = stkReglages_(), code = String(p.station || ''), g = regl[code];
  if (!g) throw new UserError('Station inconnue.');
  var d = String(p.vide_le || '').trim();
  if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > msgJour_(0))) throw new UserError('Date invalide.');
  var cap = p.capacite === undefined || p.capacite === '' ? g.capacite : stkNum_(p.capacite);
  if (!(cap >= 100 && cap <= 100000)) throw new UserError('Taille de citerne invalide.');
  var sh = stkFeuille_();
  sh.getRange(g.ligne, 2, 1, 5).setValues([[cap, d, d ? 'Saisi par la direction' : '', maintenant_(), ctx.nom]]);
  journal_(ctx, 'stock-reglage', code + ' vide_le=' + (d || '(aucune)') + ' capacite=' + cap + ' (avant : ' + (g.vide_le || '(aucune)') + ', ' + g.capacite + ')');
  return stockEstime_();
}

/* ============================ Messages et conseils aux stations (m1.14, 26/11/2026) ============================
 * La direction écrit un conseil du jour ou un message, pour toutes les stations ou une seule, avec une date et une heure.
 * Le téléphone de la station le prend à sa prochaine ouverture de l'application, puis l'affiche en notification à l'heure prévue
 * (même sans signal). Une ligne par message dans l'onglet « Messages (app) » ; « supprimer » le désactive, la ligne reste.
 */
var MSG_ONGLET = 'Messages (app)';
var MSG_ENTETES = ['id', 'cree_le', 'par', 'cible', 'date', 'heure', 'type', 'texte', 'actif', 'pousse_le', 'pousse_a'];   // les deux dernières : remplies par le relais des notifications
function msgFeuille_(creer) {
  var sh = ss_().getSheetByName(MSG_ONGLET);
  if (!sh && creer) { sh = ss_().insertSheet(MSG_ONGLET); sh.appendRow(MSG_ENTETES); sh.setFrozenRows(1); }
  else if (sh && creer && sh.getLastColumn() < MSG_ENTETES.length) sh.getRange(1, 1, 1, MSG_ENTETES.length).setValues([MSG_ENTETES]);
  return sh;
}
function msgLire_() {
  var sh = msgFeuille_(false);
  if (!sh || sh.getLastRow() < 2) return [];
  var n = sh.getLastRow(), from = Math.max(2, n - 1999);
  return sh.getRange(from, 1, n - from + 1, MSG_ENTETES.length).getValues().map(function (r, i) {
    return { ligne: from + i, id: Number(r[0]) || 0, cree_le: phTexte_(r[1]), par: String(r[2]), cible: String(r[3]).trim(), date: phJour_(r[4]),
      heure: String(r[5]).replace('h', ':'), type: String(r[6]), texte: String(r[7]).trim(), actif: /^(oui|true)$/i.test(String(r[8]).trim()),
      pousse_a: String(r[10] || '').split(',').map(function (x) { return x.trim(); }).filter(String) };
  });
}
function msgJour_(n) { return Utilities.formatDate(new Date(Date.now() + n * 864e5), TZ, 'yyyy-MM-dd'); }
/** m1.38 (27/11/2026) : les conseils aussi pour les chauffeurs. Pour qui est un message : « TOUS » = toutes les stations (pas les camions),
 * « CAMIONS » = tous les camions, « CAM:1 » = un camion, sinon le code d'une station. msgCode_ : le code qui reçoit et répond, ou ''. */
function msgCode_(app) {
  if (app.role === 'camion' && app.camion) return 'CAM:' + app.camion.code;
  return (!app.role && app.station) ? String(app.station.code) : '';
}
function msgPour_(m, code) {
  if (code.indexOf('CAM:') === 0) return m.cible === 'CAMIONS' || m.cible === code;
  return m.cible === 'TOUS' || m.cible === code;
}
/** Pour le téléphone d'une station ou d'un camion : ses messages actifs, d'avant-hier à dans 14 jours. */
function messagesStation_(app) {
  var code = msgCode_(app), du = msgJour_(-2), au = msgJour_(14);
  if (!code) throw new UserError('Réservé au téléphone d\'une station ou d\'un camion.', 'FORBIDDEN');
  var miennes = {}; repLire_().forEach(function (r) { if (r.station === code && !tstAvant_(code, r.recu_le)) miennes[r.msg_id] = r.texte; });   // la dernière réponse de cette station à chaque message
  var tousMsg = msgLire_();
  var l = tousMsg.filter(function (m) { return m.actif && msgPour_(m, code) && m.date >= du && m.date <= au; })
    .map(function (m) { return { id: m.id, date: m.date, heure: m.heure, type: m.type, texte: m.texte, pousse: m.pousse_a.indexOf(code) >= 0, reponse: miennes[m.id] || '' }; });
  // Ce téléphone a maintenant ces messages : inutile de les lui pousser. m1.56 : on n'écrit que s'il y a un message plus récent que la
  // dernière fois (le relais ne pousse qu'aux téléphones dont « msg_vu_le » est plus ancien que le message) ou si rien n'est encore noté.
  var vu = app.ligne.msg_vu_le ? phTexte_(app.ligne.msg_vu_le) : '';
  var nouveau = !vu || tousMsg.some(function (m) { return msgPour_(m, code) && m.cree_le > vu; });
  if (nouveau) try { majColonne_(APPAREILS, app.ligne._ligne, 'msg_vu_le', maintenant_()); } catch (e) { }
  return { date: msgJour_(0), messages: l };
}

/* ============================ Notifications poussées (m1.15, 26/11/2026) ============================
 * Le téléphone d'une station donne son adresse de notification (Firebase) ; elle est gardée dans la colonne « push » de l'onglet
 * « Appareils ». Un petit programme à part, « RRD Notifications », lit l'onglet « Messages (app) » et pousse à l'heure prévue les
 * messages qu'un téléphone n'a pas encore pris (« msg_vu_le » plus ancien que le message), puis note « pousse_le » et « pousse_a ».
 * Si ce relais est arrêté, rien n'est perdu : le message s'affiche à la prochaine ouverture de l'application, comme avant. */
function majColonne_(def, ligne, champ, valeur) {   // comme majCellule_, mais ajoute la colonne si elle manque
  var sh = sh_(def), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String), j = h.indexOf(champ);
  if (j < 0) { j = h.length; sh.getRange(1, j + 1).setValue(champ); }
  sh.getRange(ligne, j + 1).setValue(valeur);
}
function pushToken_(app, p) {   // m1.34 : aussi camions, direction et comptabilité (notifications du chat) ; pas les agents de transfert
  if (app.role === 'transferts' || (!app.role && !app.station)) return { garde: false };
  var t = String(p.token || '').trim();
  if (t && (t.length > 1024 || !/^[A-Za-z0-9_:.\-]+$/.test(t))) throw new UserError('Adresse de notification invalide.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    lire_(APPAREILS).forEach(function (a) {   // une adresse = un seul téléphone : on la retire d'un ancien code
      if (t && a._ligne !== app.ligne._ligne && String(a.push || '') === t) majColonne_(APPAREILS, a._ligne, 'push', '');
    });
    if (String(app.ligne.push || '') !== t) majColonne_(APPAREILS, app.ligne._ligne, 'push', t);
  } finally { lock.releaseLock(); }
  return { garde: !!t };
}
/** Réveille le relais tout de suite (sinon il passe toutes les 5 minutes). Sans effet tant que l'adresse du relais n'est pas réglée. */
function pushReveiller_() {
  try {
    var url = prop_('PUSH_RELAIS_URL');
    if (url) UrlFetchApp.fetch(url, { method: 'post', payload: '{}', contentType: 'text/plain', muteHttpExceptions: true });
  } catch (e) { }
}
function messagesListe_() {
  var noms = { TOUS: 'Toutes les stations', CAMIONS: '🚚 Tous les camions' }; stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); });
  var cams = camions_().filter(function (c) { return c.actif; }); cams.forEach(function (c) { noms['CAM:' + c.code] = '🚚 ' + c.nom; });
  var du = msgJour_(-30), parMsg = {};
  repLire_().forEach(function (r) { (parMsg[r.msg_id] = parMsg[r.msg_id] || []).push({ station: r.station, nom: noms[r.station] || r.station, ecrit_le: r.ecrit_le, texte: r.texte }); });
  return { aujourdhui: msgJour_(0), stations: stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) { return { code: String(s.code), nom: String(s.nom) }; }),
    camions: cams.map(function (c) { return { code: 'CAM:' + c.code, nom: '🚚 ' + c.nom }; }),
    messages: msgLire_().filter(function (m) { return m.actif && m.date >= du; }).sort(function (a, b) { return (a.date + a.heure) < (b.date + b.heure) ? 1 : -1; })
      .map(function (m) { return { id: m.id, date: m.date, heure: m.heure, type: m.type, texte: m.texte, cible: m.cible, cible_nom: noms[m.cible] || m.cible, par: m.par, reponses: parMsg[m.id] || [] }; }) };
}

/* ============================ Réponses des stations aux messages (m1.17, 26/11/2026) ============================
 * La station répond par une phrase au conseil du jour ou à un message (c'est le point « ✅ » du RRD Challenge, et la réponse
 * à la question du samedi). Une ligne par réponse dans l'onglet « Réponses (app) » ; rien n'est jamais modifié ni supprimé.
 * « ecrit_le » = l'heure du téléphone (heure d'Haïti) au moment où la réponse a été écrite, même si elle part plus tard faute de signal. */
var REP_ONGLET = 'Réponses (app)';
var REP_ENTETES = ['id', 'recu_le', 'station', 'msg_id', 'date_msg', 'ecrit_le', 'texte', 'appareil', 'cid', 'note'];
function repFeuille_(creer) {
  var sh = ss_().getSheetByName(REP_ONGLET);
  if (!sh && creer) { sh = ss_().insertSheet(REP_ONGLET); sh.appendRow(REP_ENTETES); sh.setFrozenRows(1); }
  return sh;
}
function repLire_() {
  var sh = repFeuille_(false);
  if (!sh || sh.getLastRow() < 2) return [];
  var n = sh.getLastRow(), from = Math.max(2, n - 2999);
  return sh.getRange(from, 1, n - from + 1, REP_ENTETES.length).getValues().map(function (r) {
    return { id: Number(r[0]) || 0, recu_le: phTexte_(r[1]), station: String(r[2]).trim(), msg_id: Number(r[3]) || 0, date_msg: phJour_(r[4]), ecrit_le: phTexte_(r[5]),
      texte: String(r[6]).trim(), cid: String(r[8]) };
  });
}
function reponseStation_(app, p) {
  var code = msgCode_(app);
  if (!code) throw new UserError('Réservé au téléphone d\'une station ou d\'un camion.', 'FORBIDDEN');
  var texte = String(p.texte || '').trim().slice(0, 500), cid = String(p.cid || '').slice(0, 40);
  if (texte.length < 3) throw new UserError('Écrivez votre réponse.');
  var m = msgLire_().filter(function (x) { return x.id === Number(p.msg_id); })[0];
  if (!m || !m.actif || !msgPour_(m, code)) throw new UserError('Ce message n\'existe plus.');
  var recu = new Date(), ecrit = new Date(Number(p.ecrit_ms) || 0), note = '';
  if (!(ecrit.getTime() > 0) || ecrit.getTime() > recu.getTime() + 10 * 60000) { note = 'heure du téléphone refusée : heure de réception utilisée'; ecrit = recu; }
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var l = repLire_();
    if (cid && l.some(function (r) { return r.cid === cid; })) return { recu: true };   // déjà reçue (nouvel essai du téléphone)
    var id = l.reduce(function (mx, r) { return Math.max(mx, r.id); }, 0) + 1;
    repFeuille_(true).appendRow([id, Utilities.formatDate(recu, TZ, 'yyyy-MM-dd HH:mm:ss'), code, m.id, m.date, Utilities.formatDate(ecrit, TZ, 'yyyy-MM-dd HH:mm:ss'),
      (/^[=+\-@]/.test(texte) ? ' ' : '') + texte, app.id, cid, note]);   // jamais une formule
  } finally { lock.releaseLock(); }
  return { recu: true };
}
function messageAjouter_(ctx, p) {
  var texte = String(p.texte || '').trim();
  if (!texte) throw new UserError('Écrivez le texte du message.');
  if (texte.length > 1500) throw new UserError('Message trop long (1 500 caractères au plus).');
  var auj = msgJour_(0), date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? String(p.date) : auj;
  var heure = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(p.heure || '')) ? String(p.heure) : '06:30';
  if (p.maintenant === true) { date = auj; heure = Utilities.formatDate(new Date(), TZ, 'HH:mm'); }   // « Envoyer maintenant » : l'heure du bureau, pas celle de l'appareil
  if (date < auj) throw new UserError('La date est déjà passée.');
  var cible = String(p.cible || 'TOUS').trim();
  if (cible !== 'TOUS' && cible !== 'CAMIONS' && !(cible.indexOf('CAM:') === 0 ? !!camDe_(cible) : stations_().some(function (s) { return String(s.code) === cible && estVrai_(s.actif); }))) throw new UserError('Station ou camion inconnu.');
  var type = p.type === 'conseil' ? 'conseil' : 'message';
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var id = msgLire_().reduce(function (mx, m) { return Math.max(mx, m.id); }, 0) + 1;
    msgFeuille_(true).appendRow([id, maintenant_(), ctx.nom, cible, date, heure.replace(':', 'h'), type, (/^[=+\-@]/.test(texte) ? ' ' : '') + texte, 'oui']);   // jamais une formule
    journal_(ctx, 'message+', id + ' ' + cible + ' ' + date + ' ' + heure);
  } finally { lock.releaseLock(); }
  if (p.maintenant === true || (date === auj && heure <= Utilities.formatDate(new Date(Date.now() + 60000), TZ, 'HH:mm'))) pushReveiller_();   // message pour maintenant : poussé tout de suite
  return messagesListe_();
}
function messageSupprimer_(ctx, p) {
  var m = msgLire_().filter(function (x) { return x.id === Number(p.id); })[0];
  if (!m) throw new UserError('Message introuvable.');
  msgFeuille_(false).getRange(m.ligne, 9).setValue('non');
  journal_(ctx, 'message-', String(m.id));
  return messagesListe_();
}

/* ============================ Camions de livraison (m1.22, 26/11/2026) ============================
 * Décisions du propriétaire (26/11/2026) : un code par camion (3 camions pour commencer) et un camion de test qui s'ouvre sur
 * plusieurs téléphones ; le chauffeur tape seulement les gallons, le prix est fixé par le bureau ; avant de livrer, il voit les
 * 5 dernières opérations du client ; les achats du camion sont suivis aussi.
 * Onglets : « Camions » (liste), « Clients camion » (clients et prix au gallon, fixés par le bureau), « Camion (app) » (une ligne par
 * livraison, paiement reçu, chargement de propane ou autre achat). Les photos vont dans un dossier Drive privé. Rien n'est supprimé :
 * « annuler » marque la ligne.
 */
var CAM_ONGLET = 'Camions', CAM_ENTETES = ['code', 'nom', 'actif', 'note'];
var CAM_DEFAUT = [['1', 'Camion 1'], ['2', 'Camion 2'], ['3', 'Camion 3'], ['TEST', 'Camion test (formation)']];
var CAM_TEST = 'TEST', CAM_CODE_TEST = 'CMT-0001';
var CCL_ONGLET = 'Clients camion', CCL_ENTETES = ['id', 'nom', 'prix_gal', 'station', 'actif', 'modifie_le', 'modifie_par', 'note', 'groupe', 'solde_depart', 'solde_depart_le', 'solde_depart_source'];
var CCL_DEFAUT = 'DEFAUT';   // ligne spéciale : prix pour un client qui n'a pas encore son prix
var COP_ONGLET = 'Camion (app)';
var COP_ENTETES = ['id', 'genre', 'date', 'camion', 'client_id', 'client', 'gallons', 'prix_gal', 'montant', 'paye', 'credit', 'devise', 'bon_no', 'fournisseur', 'detail',
  'lat', 'lon', 'precision_m', 'pris_le', 'recu_le', 'fichier_id', 'appareil', 'cid', 'annule', 'note', 'recu_no'];   // m1.59 : n° du reçu donné au client (livraison, paiement), colonne ajoutée à la fin
var COP_GENRES = ['livraison', 'paiement', 'chargement', 'achat', 'photo', 'transfert', 'reception'];   // m1.47 : transfert = propane donné à un autre camion ; reception = le camion qui reçoit confirme   // photo = preuve (compteur ou station du client, autre) pour une réclamation
var CAM_PHOTOS = ['Compteur du client', 'Station du client', 'Signature du client', 'Reçu signé', 'Autre'];   // m1.61 : signature du client sur le téléphone, ou photo du reçu papier signé
var CAM_FOURNISSEURS = ['Sodigaz', 'Haiti Propane', 'Autre'];
/* Prix et montants des livraisons : dans la monnaie des rapports de fermeture (CURRENCY), comme sur les bons du camion.
 * Un paiement ou un achat peut aussi être noté en gourdes (HTG) ou en dollars US. */
function camDevises_() { return [CURRENCY, 'HTG', 'USD'].filter(function (x, i, l) { return l.indexOf(x) === i; }); }

function camFeuille_(nom, entetes, lignes) {
  var sh = ss_().getSheetByName(nom);
  if (!sh) { sh = ss_().insertSheet(nom); sh.appendRow(entetes); sh.setFrozenRows(1); (lignes || []).forEach(function (l) { sh.appendRow(l); }); }
  return sh;
}
function camLignes_(sh, n) { return sh.getLastRow() < 2 ? [] : sh.getRange(2, 1, sh.getLastRow() - 1, n).getValues(); }
function camions_() {
  var sh = camFeuille_(CAM_ONGLET, CAM_ENTETES, CAM_DEFAUT.map(function (c) { return [c[0], c[1], 'oui', 'créé le ' + maintenant_() + ' (décision du propriétaire, 26/11/2026)']; }));
  return camLignes_(sh, 3).map(function (r) { return { code: String(r[0]).trim().toUpperCase(), nom: String(r[1] || r[0]), actif: estVrai_(r[2]) }; }).filter(function (c) { return c.code; });
}
function camDe_(station) {   // « CAM:1 » → le camion, ou null
  var code = String(station || '').trim().toUpperCase().replace(/^CAM:/, '');
  return camions_().filter(function (c) { return c.code === code && c.actif; })[0] || null;
}
/* Ajoute à droite les colonnes qui manquent dans un onglet déjà créé. N'écrit que dans des cases d'en-tête vides : rien n'est écrasé. */
function camEntetes_(sh, entetes) {
  if (sh.getLastColumn() >= entetes.length) return;
  if (sh.getMaxColumns() < entetes.length) sh.insertColumnsAfter(sh.getMaxColumns(), entetes.length - sh.getMaxColumns());
  var l = sh.getRange(1, 1, 1, entetes.length).getValues()[0];
  for (var i = 0; i < entetes.length; i++) if (!String(l[i] || '').trim()) sh.getRange(1, i + 1).setValue(entetes[i]);
}
/* Clients des camions. « groupe » réunit les points de livraison d'un même client (m1.26) ; « solde_depart » est ce que le client devait
 * au soir de « solde_depart_le », écrit par le bureau avec sa source : l'application ne l'invente jamais (vide = pas de solde de départ). */
function camClients_() {
  var sh = camFeuille_(CCL_ONGLET, CCL_ENTETES, [[CCL_DEFAUT, '(prix pour un client sans prix)', '', '', 'oui', maintenant_(), '', 'à remplir par le bureau']]);
  camEntetes_(sh, CCL_ENTETES);
  return camLignes_(sh, CCL_ENTETES.length).map(function (r, i) {
    var dep = r[9] === '' || r[9] === null || r[9] === undefined || String(r[9]).trim() === '' ? null : stkNum_(r[9]);
    return { ligne: i + 2, id: String(r[0]).trim(), nom: String(r[1] || '').trim(), prix: stkNum_(r[2]) || 0, station: String(r[3] || '').trim().toUpperCase(), actif: estVrai_(r[4]),
      groupe: String(r[8] || '').trim(), depart: dep, depart_le: dep === null ? '' : phJour_(r[10]), depart_source: dep === null ? '' : String(r[11] || '').trim() };
  }).filter(function (c) { return c.id; });
}
/* ============================ Soldes des clients des camions (m1.26, 27/11/2026) ============================
 * Demande du propriétaire (27/11/2026) : savoir ce que chaque client doit, en réunissant les stations d'un même client.
 * Solde = solde de départ (bureau) + crédits des livraisons − paiements reçus, dans la monnaie des rapports.
 * Les gourdes sont converties (5 gourdes = 1 dollar haïtien) ; les paiements dans une autre monnaie sont listés à part, jamais convertis.
 * Opérations annulées et camion de test : jamais comptés. Une livraison sans prix n'a pas de montant : elle est signalée, pas estimée. */
function camCle_(o) { return o.client_id || ('N:' + String(o.client || '').trim().toLowerCase()); }
function camArr_(x) { return Math.round(x * 100) / 100; }
function camEffet_(o) {   // effet d'une opération sur le solde, dans la monnaie des rapports ; null = à part (sans prix, autre monnaie)
  if (o.genre === 'livraison') return o.montant === '' ? null : (Number(o.credit) || 0);
  if (o.devise === CURRENCY) return -(Number(o.montant) || 0);
  if (o.devise === 'HTG' && CURRENCY === 'dollars haïtiens') return -camArr_((Number(o.montant) || 0) / 5);
  return null;
}
function camCompte_(o, c) {   // l'opération entre-t-elle dans le solde de ce client ?
  if (o.annule || o.camion === CAM_TEST || (o.genre !== 'livraison' && o.genre !== 'paiement')) return false;
  return !(c && c.depart !== null && c.depart_le && o.date <= c.depart_le);   // déjà comprise dans le solde de départ
}
function camSoldes_(clients, ops) {
  var par = {}, info = {};
  var fiche = function (k, nom) { return par[k] = par[k] || { cle: k, nom: nom, groupe: '', actif: true, depart: null, depart_le: '', depart_source: '', credit: 0, paye: 0, autres: {}, sans_prix: 0, dernier: '', solde: 0 }; };
  clients.forEach(function (c) {
    if (c.id === CCL_DEFAUT) return;
    info[c.id] = c; var f = fiche(c.id, c.nom); f.groupe = c.groupe; f.actif = c.actif; f.depart = c.depart; f.depart_le = c.depart_le; f.depart_source = c.depart_source;
  });
  ops.forEach(function (o) {
    var k = camCle_(o);
    if (!camCompte_(o, info[k])) return;
    var f = fiche(k, o.client), e = camEffet_(o);
    if (o.date > f.dernier) f.dernier = o.date;
    if (e === null) { if (o.genre === 'livraison') f.sans_prix++; else f.autres[o.devise] = camArr_((f.autres[o.devise] || 0) + (Number(o.montant) || 0)); }
    else if (e >= 0) f.credit += e; else f.paye += -e;
  });
  Object.keys(par).forEach(function (k) { var f = par[k]; f.credit = camArr_(f.credit); f.paye = camArr_(f.paye); f.solde = camArr_((f.depart || 0) + f.credit - f.paye); });
  return par;
}
/** Les soldes réunis par client (groupe), le plus gros d'abord. Un client sans groupe est seul dans le sien. */
function camGroupes_(par) {
  var g = {};
  Object.keys(par).forEach(function (k) {
    var f = par[k], cle = f.groupe ? 'G:' + f.groupe.toUpperCase() : k;
    var x = g[cle] = g[cle] || { cle: cle, nom: f.groupe || f.nom, groupe: f.groupe, solde: 0, autres: {}, sans_prix: 0, dernier: '', membres: [] };
    x.solde = camArr_(x.solde + f.solde); x.sans_prix += f.sans_prix; if (f.dernier > x.dernier) x.dernier = f.dernier;
    Object.keys(f.autres).forEach(function (d) { x.autres[d] = camArr_((x.autres[d] || 0) + f.autres[d]); });
    x.membres.push({ cle: f.cle, nom: f.nom, actif: f.actif, solde: f.solde, depart: f.depart, depart_le: f.depart_le, depart_source: f.depart_source, credit: f.credit, paye: f.paye, sans_prix: f.sans_prix, dernier: f.dernier });
  });
  return Object.keys(g).map(function (k) { g[k].membres.sort(function (a, b) { return a.nom.toLowerCase() < b.nom.toLowerCase() ? -1 : 1; }); return g[k]; })
    .sort(function (a, b) { return b.solde - a.solde || (a.nom.toLowerCase() < b.nom.toLowerCase() ? -1 : 1); });
}
/** Direction / comptabilité : relevé d'un client (ou de tout un groupe) — chaque livraison et chaque paiement, avec le solde après chacun. */
function camReleve_(p) {
  var clients = camClients_(), ops = camOps_(8000), par = camSoldes_(clients, ops), cle = String(p.cle || '');
  var gr = camGroupes_(par).filter(function (x) { return x.cle === cle; })[0];
  if (!gr) throw new UserError('Client introuvable.');
  var dans = {}, info = {}; gr.membres.forEach(function (m) { dans[m.cle] = m; }); clients.forEach(function (c) { info[c.id] = c; });
  var depart = 0; gr.membres.forEach(function (m) { depart += m.depart || 0; });
  var solde = camArr_(depart), lignes = ops.filter(function (o) { var k = camCle_(o); return dans[k] && camCompte_(o, info[k]); })
    .sort(function (a, b) { return a.pris_le < b.pris_le ? -1 : 1; }).map(function (o) {
      var e = camEffet_(o); if (e !== null) solde = camArr_(solde + e);
      return { id: o.id, date: o.date, heure: o.pris_le.slice(11, 16), camion: o.camion, client: o.client, genre: o.genre, gallons: o.gallons, prix: o.prix, montant: o.montant, paye: o.paye, credit: o.credit,
        devise: o.devise, bon_no: o.bon_no, effet: e, solde: solde, fichier: o.fichier_id };
    });
  return { cle: gr.cle, nom: gr.nom, groupe: gr.groupe, devise: CURRENCY, depart: camArr_(depart), membres: gr.membres, lignes: lignes, solde: gr.solde, autres: gr.autres, sans_prix: gr.sans_prix, calcule_le: maintenant_() };
}
function camOps_(max) {
  var sh = camFeuille_(COP_ONGLET, COP_ENTETES), n = sh.getLastRow();
  if (n < 2) return [];
  var from = Math.max(2, n - (max || 8000) + 1), vide = function (v) { return v === '' || v === null ? '' : Number(v); };
  return sh.getRange(from, 1, n - from + 1, COP_ENTETES.length).getValues().map(function (r, i) {
    return { ligne: from + i, id: String(r[0]), genre: String(r[1]), date: phJour_(r[2]), camion: String(r[3]).trim().toUpperCase(), client_id: String(r[4] || ''), client: String(r[5] || ''),
      gallons: vide(r[6]), prix: vide(r[7]), montant: vide(r[8]), paye: vide(r[9]), credit: vide(r[10]), devise: String(r[11] || 'HTG'), bon_no: String(r[12] || ''),
      fournisseur: String(r[13] || ''), detail: String(r[14] || ''), lat: vide(r[15]), lon: vide(r[16]), prec: vide(r[17]), pris_le: phTexte_(r[18]), recu_le: phTexte_(r[19]),
      fichier_id: String(r[20] || ''), cid: String(r[22] || ''), annule: estVrai_(r[23]), note: String(r[24] || ''), recu_no: String(r[25] || '') };
  });
}
function camPourTel_(o) {   // ce que le téléphone du camion reçoit d'une opération
  return { cid: o.cid, genre: o.genre, date: o.date, heure: o.pris_le.slice(11, 16), camion: o.camion, client_id: o.client_id, client: o.client, gallons: o.gallons, prix: o.prix,
    montant: o.montant, paye: o.paye, credit: o.credit, devise: o.devise, bon_no: o.bon_no, fournisseur: o.fournisseur, detail: o.detail, recu_no: o.recu_no };
}
/** Écran de départ du téléphone d'un camion : clients et prix, 5 dernières opérations de chaque client, opérations du jour. */
function camInit_(app) {
  var cam = app.camion, auj = msgJour_(0), test = cam.code === CAM_TEST;
  var clients = camClients_(), defaut = clients.filter(function (c) { return c.id === CCL_DEFAUT; })[0];
  var ops = camOps_(8000).filter(function (o) { return !o.annule && (test || o.camion !== CAM_TEST); });
  var hist = {};
  ops.forEach(function (o) {
    if (o.genre !== 'livraison' && o.genre !== 'paiement') return;
    var k = o.client_id || ('N:' + o.client.toLowerCase());
    (hist[k] = hist[k] || []).push(camPourTel_(o));
  });
  Object.keys(hist).forEach(function (k) { hist[k] = hist[k].slice(-5).reverse(); });
  var par = camSoldes_(clients, ops.filter(function (o) { return o.camion !== CAM_TEST; })), grp = {};
  camGroupes_(par).forEach(function (g) { if (g.groupe) g.membres.forEach(function (m) { grp[m.cle] = { nom: g.nom, solde: g.solde, nb: g.membres.length }; }); });
  return { version: MOBILE_VERSION, mode: 'camion', devise: CURRENCY, camion: { code: cam.code, nom: cam.nom, test: test }, date: auj, equipement: magEquipOuvert_('CAM:' + cam.code) ? 1 : 0,
    clients: clients.filter(function (c) { return c.actif && c.id !== CCL_DEFAUT; }).map(function (c) {
      var x = { id: c.id, nom: c.nom, prix: c.prix, solde: par[c.id] ? par[c.id].solde : 0 }, g = grp[c.id];
      if (g && g.nb > 1) { x.groupe = g.nom; x.solde_groupe = g.solde; x.nb_groupe = g.nb; }
      return x;
    })
      .sort(function (a, b) { return a.nom.toLowerCase() < b.nom.toLowerCase() ? -1 : 1; }),
    prix_defaut: defaut ? defaut.prix : 0, historique: hist, fournisseurs: CAM_FOURNISSEURS, types_photo: CAM_PHOTOS, devises: camDevises_(),
    jour: ops.filter(function (o) { return o.camion === cam.code && o.date === auj; }).map(camPourTel_), rapports: camRapportsTel_(cam.code, ops),
    autres_camions: camions_().filter(function (c) { return c.actif && (test ? c.code === CAM_TEST : c.code !== CAM_TEST && c.code !== cam.code); }).map(function (c) { return { code: 'CAM:' + c.code, nom: c.nom }; }),
    a_recevoir: camTransferts_(ops).filter(function (t) { return t.vers === cam.code && !t.recu && t.date >= msgJour_(-14); }).map(function (t) { var s = camDe_(t.de); return { id: t.id, date: t.date, heure: t.heure, de: s ? s.nom : t.de, gallons: t.gallons, code: t.code }; }) };
}
/** Une opération envoyée par le téléphone d'un camion. Le prix vient toujours du bureau ; le chauffeur ne tape que les gallons. */
function camEnvoyer_(app, p) {
  if (app.role !== 'camion' || !app.camion) throw new UserError('Réservé au téléphone d\'un camion.', 'FORBIDDEN');
  var cam = app.camion, genre = String(p.genre || '');
  if (COP_GENRES.indexOf(genre) < 0) throw new UserError('Opération inconnue.');
  var cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) throw new UserError('Opération sans identifiant.');
  var photo = String(p.photo || ''), m = photo.match(/^data:image\/jpeg;base64,(.+)$/), octets = null;
  if (photo && !m) throw new UserError('Photo invalide.');
  if (m) { octets = Utilities.base64Decode(m[1]); if (octets.length > 3000000) throw new UserError('Photo trop lourde.'); }
  if (!octets && ['paiement', 'livraison', 'transfert', 'reception'].indexOf(genre) < 0) throw new UserError('Il faut la photo du bon ou du reçu.');   // m1.60 : livraison sans photo (RRD donne le reçu au client) ; m1.62 : transferts entre camions sans photo
  var recu = new Date(), auj = Utilities.formatDate(recu, TZ, 'yyyy-MM-dd'), pris = new Date(Number(p.pris_ms) || 0), note = String(p.note || '').slice(0, 200);
  if (!(pris.getTime() > 0) || pris.getTime() > recu.getTime() + 10 * 60000) { note = (note ? note + ' ; ' : '') + 'Heure du téléphone refusée : heure de réception utilisée'; pris = recu; }
  else if (recu.getTime() - pris.getTime() > 31 * 864e5) throw new UserError('Opération trop ancienne (plus de 31 jours).');
  var date = Utilities.formatDate(pris, TZ, 'yyyy-MM-dd');
  var nombre = function (v, quoi, oblig) {
    var s = String(v === undefined || v === null ? '' : v).trim(); if (!s && !oblig) return '';
    var x = phNombre_(s); if (!x || !(Number(x) > 0)) throw new UserError(quoi + ' illisible. Écrivez seulement les chiffres.');
    return Number(x);
  };
  var devise = camDevises_().indexOf(String(p.devise)) >= 0 ? String(p.devise) : CURRENCY;
  var l = { client_id: '', client: '', gallons: '', prix: '', montant: '', paye: '', credit: '', devise: CURRENCY, bon_no: String(p.bon_no || '').trim().slice(0, 40), fournisseur: '', detail: '' };
  if (genre === 'livraison' || genre === 'paiement') {
    var clients = camClients_(), c = clients.filter(function (x) { return x.id === String(p.client_id || '') && x.id !== CCL_DEFAUT; })[0];
    l.client = c ? c.nom : String(p.client || '').trim().slice(0, 80);
    if (!l.client) throw new UserError('Choisissez le client.');
    l.client_id = c ? c.id : '';
    if (genre === 'livraison') {
      l.gallons = nombre(p.gallons, 'Nombre de gallons', true);
      if (l.gallons > 20000) throw new UserError('Plus de 20 000 gallons : vérifiez le chiffre.');
      var defaut = clients.filter(function (x) { return x.id === CCL_DEFAUT; })[0];
      var prix = c && c.prix > 0 ? c.prix : (defaut && defaut.prix > 0 ? defaut.prix : 0);
      var mode = String(p.mode || '');
      if (['comptant', 'credit', 'partie'].indexOf(mode) < 0) throw new UserError('Dites si le client a payé, ou si c\'est à crédit.');
      if (prix > 0) {
        l.prix = prix; l.montant = Math.round(l.gallons * prix * 100) / 100;
        l.paye = mode === 'comptant' ? l.montant : mode === 'credit' ? 0 : nombre(p.paye, 'Montant reçu', true);
        if (l.paye > l.montant) throw new UserError('Le montant reçu dépasse le montant de la livraison (' + l.montant + ' ' + devA_(CURRENCY) + ').');
        l.credit = Math.round((l.montant - l.paye) * 100) / 100;
      } else {   // pas de prix au bureau : on ne l'invente pas, le montant reste vide
        if (mode === 'partie') l.paye = nombre(p.paye, 'Montant reçu', true); else if (mode === 'credit') l.paye = 0;
        note = (note ? note + ' ; ' : '') + 'Prix pas encore fixé par le bureau (' + (mode === 'comptant' ? 'payé comptant' : mode === 'credit' ? 'à crédit' : 'une partie payée') + ')';
      }
    } else {
      l.montant = nombre(p.montant, 'Montant reçu', true); l.paye = l.montant; l.devise = devise;
    }
  } else if (genre === 'photo') {
    var cp = camClients_().filter(function (x) { return x.id === String(p.client_id || '') && x.id !== CCL_DEFAUT; })[0];
    l.client = cp ? cp.nom : String(p.client || '').trim().slice(0, 80); l.client_id = cp ? cp.id : '';
    l.detail = CAM_PHOTOS.indexOf(String(p.detail)) >= 0 ? String(p.detail) : 'Autre';
  } else if (genre === 'transfert') {   // m1.47 : propane donné à un autre camion
    var vers = camDe_(String(p.vers || ''));
    if (!vers) throw new UserError('Choisissez le camion qui reçoit.');
    if ((vers.code === CAM_TEST) !== (cam.code === CAM_TEST)) throw new UserError('Le camion de test ne fait de transferts qu\'avec lui-même.');
    if (vers.code === cam.code && cam.code !== CAM_TEST) throw new UserError('Choisissez un autre camion.');
    l.client_id = 'CAM:' + vers.code; l.client = vers.nom;
    l.gallons = nombre(p.gallons, 'Nombre de gallons', true);
    if (l.gallons > 20000) throw new UserError('Plus de 20 000 gallons : vérifiez le chiffre.');
  } else if (genre === 'reception') {   // m1.47 : le camion qui reçoit confirme les gallons d'un transfert
    /* m1.63 : ou avec le code du transfert (5 caractères, fait sur le téléphone qui donne, sans signal). Si le transfert n'est pas encore
     * arrivé au bureau, la réception est gardée avec son code et s'apparie toute seule quand il arrive. */
    var opsT = camOps_(8000), trs = camTransferts_(opsT), code = trCodeNet_(p.code), tr = null;
    if (p.transfert) tr = trs.filter(function (x) { return x.id === String(p.transfert) || x.cid === String(p.transfert); })[0] || null;
    if (!tr && code) {
      if (!trCodeOk_(code)) throw new UserError('Code de transfert faux. Vérifiez les 5 caractères avec le chauffeur qui donne.');
      tr = trs.filter(function (x) { return x.code === code && !x.recu; })[0] || trs.filter(function (x) { return x.code === code; })[0] || null;
      var dejaCode = opsT.filter(function (o) { return o.genre === 'reception' && !o.annule && o.recu_no === code; })[0];
      if (dejaCode && dejaCode.cid === cid) return { recu: true, deja: true, cid: cid };   // même envoi répété
      if (dejaCode) throw new UserError('Ce code de transfert a déjà servi (' + dejaCode.date + ').');
    }
    if (tr) {
      if (tr.vers !== cam.code) throw new UserError('Ce transfert est pour un autre camion (' + (tr.vers_nom || tr.vers) + ').');
      if (tr.recu) return { recu: true, deja: true, cid: cid };
      var src = camDe_(tr.de) || { code: tr.de, nom: tr.de };
      l.client_id = 'CAM:' + src.code; l.client = src.nom; l.bon_no = tr.id;
      l.gallons = nombre(p.gallons, 'Nombre de gallons reçus', true);
      if (Math.abs(l.gallons - (Number(tr.gallons) || 0)) >= 1) note = (note ? note + ' ; ' : '') + 'Écart : ' + tr.gallons + ' gal envoyés, ' + l.gallons + ' reçus';
    } else if (code) {
      l.client_id = ''; l.client = 'Camion (code ' + code + ')'; l.bon_no = '';
      l.gallons = nombre(p.gallons, 'Nombre de gallons reçus', true);
      note = (note ? note + ' ; ' : '') + 'Transfert du camion qui donne pas encore reçu au bureau';
    } else throw new UserError('Transfert introuvable pour ce camion. Actualisez l\'écran ou entrez le code du transfert.');
    if (l.gallons > 20000) throw new UserError('Plus de 20 000 gallons : vérifiez le chiffre.');
  } else if (genre === 'chargement') {
    l.fournisseur = String(p.fournisseur || '').trim().slice(0, 60);
    if (!l.fournisseur) throw new UserError('Choisissez le fournisseur.');
    l.gallons = nombre(p.gallons, 'Nombre de gallons', true);
    if (l.gallons > 20000) throw new UserError('Plus de 20 000 gallons : vérifiez le chiffre.');
  } else {
    l.detail = String(p.detail || '').trim().slice(0, 120);
    if (!l.detail) throw new UserError('Écrivez ce qui a été acheté.');
    l.montant = nombre(p.montant, 'Montant', true); l.devise = devise;
  }
  var gps = function (v, max) { var x = Number(v); return v === '' || v === undefined || v === null || isNaN(x) || Math.abs(x) > max ? '' : Math.round(x * 1e6) / 1e6; };
  var lat = gps(p.lat, 90), lon = gps(p.lon, 180), prec = lat === '' || lon === '' ? '' : Math.round(Number(p.precision) || 0);
  var recuNo = genre === 'reception' ? (code || '') : ['livraison', 'paiement', 'photo', 'transfert'].indexOf(genre) >= 0 ? String(p.recu_no || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : '';
  if (genre === 'transfert' && recuNo && !trCodeOk_(recuNo)) recuNo = '';   // m1.63 : code du transfert (fait sur le téléphone qui donne)   // m1.59 : n° imprimé sur le reçu du client
  if (lat === '' || lon === '') throw new UserError('Position GPS manquante. Allumez la localisation du téléphone, puis refaites l\'opération.', 'GPS');   // propriétaire, 26/11/2026 : toujours la position
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var sh = camFeuille_(COP_ONGLET, COP_ENTETES), n = sh.getLastRow(), col = COP_ENTETES.indexOf('cid') + 1;
    if (recuNo && String(sh.getRange(1, 26).getValue()) !== 'recu_no') sh.getRange(1, 26).setValue('recu_no');   // m1.59 : en-tête de la nouvelle colonne
    if (n > 1) {
      var from = Math.max(2, n - 2999), cids = sh.getRange(from, col, n - from + 1, 1).getValues();
      for (var i = 0; i < cids.length; i++) if (String(cids[i][0]) === cid) return { recu: true, deja: true, cid: cid };
    }
    var fid = '';
    if (octets) {
      var nomF = 'CAM' + cam.code + '_' + genre + '_' + date + '_' + Utilities.formatDate(pris, TZ, 'HHmmss') + '.jpg';
      var f = phDossier_({ code: 'CAM' + cam.code, nom: cam.nom }, date, 'CAM', 'RRD – Camions (app, privé)').createFile(Utilities.newBlob(octets, 'image/jpeg', nomF));
      f.setDescription('Camion (application RRD) — ' + cam.nom + ' — ' + genre + ' — ' + (l.client || l.fournisseur || l.detail) + ' — ' + cid);
      fid = f.getId();
    }
    var id = 'C' + Utilities.formatDate(recu, TZ, 'yyMMdd') + '-' + n;
    sh.appendRow([id, genre, date, cam.code, l.client_id, l.client, l.gallons, l.prix, l.montant, l.paye, l.credit, l.devise, l.bon_no, l.fournisseur, l.detail, lat, lon, prec,
      Utilities.formatDate(pris, TZ, 'yyyy-MM-dd HH:mm:ss'), Utilities.formatDate(recu, TZ, 'yyyy-MM-dd HH:mm:ss'), fid, app.id, cid, '', note].concat(recuNo ? [recuNo] : []));
    return { recu: true, cid: cid, id: id, prix: l.prix, montant: l.montant, paye: l.paye, credit: l.credit, recu_no: recuNo };
  } finally { lock.releaseLock(); }
}
/** Direction / comptabilité : opérations des camions entre deux dates, totaux, clients et prix. */
function camListe_(p) {
  var auj = msgJour_(0), ok = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')); };
  var au = ok(p.au) ? String(p.au) : auj, du = ok(p.du) ? String(p.du) : au, filtre = String(p.camion || '').trim().toUpperCase();
  var cams = camions_(), noms = {}; cams.forEach(function (c) { noms[c.code] = c.nom; });
  var toutes = camOps_(8000), lesClients = camClients_(), soldes = camGroupes_(camSoldes_(lesClients, toutes));
  var ops = toutes.filter(function (o) { return o.date >= du && o.date <= au && (filtre ? o.camion === filtre : o.camion !== CAM_TEST); })
    .sort(function (a, b) { return a.pris_le < b.pris_le ? 1 : -1; });
  var t = { livre: 0, charge: 0, montant: 0, paye: 0, credit: 0, encaisse: 0, sans_prix: 0, achats: {}, tr_envoye: 0, tr_recu: 0 };
  ops.forEach(function (o) {
    if (o.annule) return;
    if (o.genre === 'livraison') { t.livre += Number(o.gallons) || 0; if (o.montant === '') t.sans_prix++; else { t.montant += o.montant; t.paye += Number(o.paye) || 0; t.credit += Number(o.credit) || 0; } }
    else if (o.genre === 'chargement') t.charge += Number(o.gallons) || 0;
    else if (o.genre === 'transfert') t.tr_envoye += Number(o.gallons) || 0;
    else if (o.genre === 'reception') t.tr_recu += Number(o.gallons) || 0;
    else if (o.genre === 'paiement') { if (o.devise === CURRENCY) t.encaisse += Number(o.montant) || 0; else t.achats['Paiements reçus en ' + o.devise] = (t.achats['Paiements reçus en ' + o.devise] || 0) + (Number(o.montant) || 0); }
    else if (o.genre === 'achat') t.achats[o.devise] = (t.achats[o.devise] || 0) + (Number(o.montant) || 0);
  });
  return { du: du, au: au, aujourdhui: auj, camion: filtre, camions: cams, totaux: t, devise: CURRENCY, rapports: camRapportsVue_(du, au, filtre), stations: stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) { return { code: String(s.code), nom: String(s.nom) }; }),
    clients: lesClients.map(function (c) { return { id: c.id, nom: c.nom, prix: c.prix, station: c.station, actif: c.actif, groupe: c.groupe, depart: c.depart, depart_le: c.depart_le, depart_source: c.depart_source }; }),
    soldes: soldes,
    transferts: camTransferts_(toutes).filter(function (x) { return (x.date >= du && x.date <= au) || !x.recu; }).filter(function (x) { return filtre ? (x.de === filtre || x.vers === filtre) : x.de !== CAM_TEST; })
      .map(function (x) { x.de_nom = noms[x.de] || x.de; return x; }),
    receptions_seules: camReceptionsSeules_(toutes).filter(function (x) { return filtre ? x.camion === filtre : x.camion !== CAM_TEST; }).map(function (x) { x.camion_nom = noms[x.camion] || x.camion; return x; }),   // m1.63
    ops: ops.map(function (o) { var x = camPourTel_(o); x.id = o.id; x.camion_nom = noms[o.camion] || o.camion; x.fichier = o.fichier_id; x.lat = o.lat; x.lon = o.lon; x.prec = o.prec; x.annule = o.annule; x.note = o.note; return x; }) };
}
/** Le bureau crée un client ou change son prix (aussi le prix par défaut, id = DEFAUT). Le changement ne touche pas les livraisons déjà reçues. */
function camClient_(ctx, p) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var clients = camClients_(), sh = ss_().getSheetByName(CCL_ONGLET), id = String(p.id || '').trim();
    var prix = p.prix === undefined || p.prix === null || String(p.prix).trim() === '' ? null : Number(phNombre_(String(p.prix)));
    if (prix !== null && !(prix > 0 && prix < 100000)) throw new UserError('Prix au gallon invalide.');
    var station = String(p.station || '').trim().toUpperCase();
    if (station && !stations_().some(function (s) { return String(s.code) === station; })) throw new UserError('Station inconnue.');
    if (id) {
      var c = clients.filter(function (x) { return x.id === id; })[0];
      if (!c) throw new UserError('Client introuvable.');
      var nom = id === CCL_DEFAUT ? c.nom : (String(p.nom || '').trim().slice(0, 80) || c.nom);
      sh.getRange(c.ligne, 2, 1, 6).setValues([[nom, prix === null ? (c.prix || '') : prix, p.station === undefined ? c.station : station, p.actif === undefined ? (c.actif ? 'oui' : 'non') : (p.actif ? 'oui' : 'non'), maintenant_(), ctx.nom]]);
      journal_(ctx, 'camion-client', id + ' ' + nom + ' prix=' + (prix === null ? c.prix : prix) + ' (avant : ' + c.prix + ')');
      if (p.groupe !== undefined && id !== CCL_DEFAUT) {
        var groupe = String(p.groupe || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        var meme = clients.filter(function (x) { return x.groupe && x.groupe.toUpperCase() === groupe.toUpperCase(); })[0];
        if (meme) groupe = meme.groupe;   // même écriture que le groupe qui existe déjà
        sh.getRange(c.ligne, 9).setValue(groupe);
        journal_(ctx, 'camion-groupe', id + ' ' + nom + ' groupe=« ' + groupe + ' » (avant : « ' + c.groupe + ' »)');
      }
      if (p.depart !== undefined && id !== CCL_DEFAUT) {
        var avant = c.depart === null ? 'aucun' : c.depart + ' au ' + c.depart_le + ' (' + c.depart_source + ')';
        if (String(p.depart === null ? '' : p.depart).trim() === '') {
          sh.getRange(c.ligne, 10, 1, 3).setValues([['', '', '']]);
          journal_(ctx, 'camion-solde-depart', id + ' ' + nom + ' retiré (avant : ' + avant + ')');
        } else {
          var dep = Number(phNombre_(String(p.depart).trim().replace(/^-/, ''))) * (/^-/.test(String(p.depart).trim()) ? -1 : 1);
          if (isNaN(dep) || Math.abs(dep) > 100000000 || phNombre_(String(p.depart).trim().replace(/^-/, '')) === '') throw new UserError('Solde de départ illisible. Écrivez seulement les chiffres.');
          var le = String(p.depart_le || ''), src = String(p.depart_source || '').trim().slice(0, 200);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(le) || le > msgJour_(0)) throw new UserError('Donnez la date du solde de départ (pas dans le futur).');
          if (src.length < 3) throw new UserError('Écrivez d\'où vient ce solde (cahier, feuille, relevé…).');
          sh.getRange(c.ligne, 10, 1, 3).setValues([[dep, le, src + ' — ' + ctx.nom + ', ' + maintenant_()]]);
          journal_(ctx, 'camion-solde-depart', id + ' ' + nom + ' ' + dep + ' au ' + le + ' — ' + src + ' (avant : ' + avant + ')');
        }
      }
    } else {
      var nomN = String(p.nom || '').trim().slice(0, 80);
      if (!nomN) throw new UserError('Écrivez le nom du client.');
      if (clients.some(function (x) { return x.nom.toLowerCase() === nomN.toLowerCase(); })) throw new UserError('Ce client existe déjà.');
      var num = 1; clients.forEach(function (x) { var k = Number(x.id.replace(/^K/, '')); if (k >= num) num = k + 1; });
      var grN = String(p.groupe || '').trim().replace(/\s+/g, ' ').slice(0, 40), memeN = clients.filter(function (x) { return x.groupe && x.groupe.toUpperCase() === grN.toUpperCase(); })[0];
      sh.appendRow(['K' + num, nomN, prix === null ? '' : prix, station, 'oui', maintenant_(), ctx.nom, 'créé par le bureau', memeN ? memeN.groupe : grN]);
      journal_(ctx, 'camion-client+', 'K' + num + ' ' + nomN + ' prix=' + (prix === null ? '' : prix));
    }
  } finally { lock.releaseLock(); }
  return camListe_(p.vue || {});
}
function camAnnuler_(ctx, p) {
  var motif = String(p.motif || '').trim().slice(0, 150);
  if (!motif) throw new UserError('Écrivez la raison.');
  var o = camOps_(8000).filter(function (x) { return x.id === String(p.id || ''); })[0];
  if (!o) throw new UserError('Opération introuvable.');
  if (o.annule) throw new UserError('Déjà annulée.');
  var sh = ss_().getSheetByName(COP_ONGLET);
  sh.getRange(o.ligne, COP_ENTETES.indexOf('annule') + 1, 1, 2).setValues([['oui', (o.note ? o.note + ' ; ' : '') + 'Annulée le ' + maintenant_() + ' par ' + ctx.nom + ' : ' + motif]]);
  journal_(ctx, 'camion-annule', o.id + ' ' + o.genre + ' ' + (o.client || o.fournisseur || o.detail) + ' : ' + motif);
  return camListe_(p.vue || {});
}

/* ============================ Rapport du jour des camions (m1.23, 26/11/2026) ============================
 * Demande du propriétaire (26/11/2026) : un rapport par camion et par jour. Le téléphone du camion montre le résumé de la journée
 * (calculé avec les opérations déjà reçues) ; le chauffeur écrit seulement les employés du camion et l'argent remis. Le bureau garde
 * une photo des totaux au moment du rapport dans « Rapports camion (app) ». Un seul rapport par camion et par jour ; « annuler »
 * (direction) marque la ligne et le chauffeur peut le refaire.
 */
var CRP_ONGLET = 'Rapports camion (app)';
var CRP_ENTETES = ['id', 'date', 'camion', 'employes', 'charge_gal', 'livre_gal', 'nb_livraisons', 'montant_livraisons', 'recu_livraisons', 'credit', 'paiements_recus', 'achats',
  'autres_monnaies', 'argent_attendu', 'argent_remis', 'difference', 'sans_prix', 'note', 'fait_le', 'recu_le', 'fichier_id', 'appareil', 'cid', 'annule',
  'depose', 'depose_pour', 'depose_par', 'remis_bureau', 'remis_bureau_a', 'en_main', 'en_main_par', 'transfert_envoye_gal', 'transfert_recu_gal'];
/* Où est l'argent de la journée (m1.27, propriétaire, 27/11/2026) : déposé à la banque, remis au bureau, ou gardé en main — chaque montant avec
 * le nom de la personne qui a l'argent. « argent_remis » reste le total des trois. Un rapport d'avant m1.27 n'a que le total : le détail reste vide. */
/** Totaux d'un camion pour un jour, dans la monnaie des rapports. Les gourdes sont converties (5 gourdes = 1 dollar haïtien) ; les dollars US sont listés à part. */
function camTotauxJour_(ops, camion, date) {
  var t = { charge: 0, livre: 0, nb: 0, montant: 0, recu: 0, credit: 0, paiements: 0, achats: 0, autres: {}, sans_prix: 0, tr_envoye: 0, tr_recu: 0 };
  var conv = function (o, signe) {   // montant dans la monnaie des rapports, ou null (à lister à part)
    if (o.devise === CURRENCY) return Number(o.montant) || 0;
    if (o.devise === 'HTG' && CURRENCY === 'dollars haïtiens') return Math.round((Number(o.montant) || 0) / 5 * 100) / 100;
    var k = (signe > 0 ? 'Paiements reçus en ' : 'Achats en ') + o.devise; t.autres[k] = (t.autres[k] || 0) + (Number(o.montant) || 0); return null;
  };
  ops.forEach(function (o) {
    if (o.annule || o.camion !== camion || o.date !== date) return;
    if (o.genre === 'chargement') t.charge += Number(o.gallons) || 0;
    else if (o.genre === 'transfert') t.tr_envoye += Number(o.gallons) || 0;   // m1.47 : pas d'argent, seulement du propane
    else if (o.genre === 'reception') t.tr_recu += Number(o.gallons) || 0;
    else if (o.genre === 'livraison') { t.nb++; t.livre += Number(o.gallons) || 0; if (o.montant === '') t.sans_prix++; else { t.montant += o.montant; t.credit += Number(o.credit) || 0; } t.recu += Number(o.paye) || 0; }
    else if (o.genre === 'paiement') { var p = conv(o, 1); if (p !== null) t.paiements += p; }
    else if (o.genre === 'achat') { var a = conv(o, -1); if (a !== null) t.achats += a; }
  });
  ['charge', 'livre', 'montant', 'recu', 'credit', 'paiements', 'achats', 'tr_envoye', 'tr_recu'].forEach(function (k) { t[k] = Math.round(t[k] * 100) / 100; });
  t.attendu = Math.round((t.recu + t.paiements - t.achats) * 100) / 100;
  return t;
}
function camRapports_(max) {
  var sh = camFeuille_(CRP_ONGLET, CRP_ENTETES), n = sh.getLastRow();
  camEntetes_(sh, CRP_ENTETES);
  if (n < 2) return [];
  var from = Math.max(2, n - (max || 3000) + 1), nbr = function (v) { return v === '' || v === null ? '' : Number(v); };
  return sh.getRange(from, 1, n - from + 1, CRP_ENTETES.length).getValues().map(function (r, i) {
    return { ligne: from + i, id: String(r[0]), date: phJour_(r[1]), camion: String(r[2]).trim().toUpperCase(), employes: String(r[3] || ''), charge: nbr(r[4]), livre: nbr(r[5]), nb: nbr(r[6]), montant: nbr(r[7]),
      recu: nbr(r[8]), credit: nbr(r[9]), paiements: nbr(r[10]), achats: nbr(r[11]), autres: String(r[12] || ''), attendu: nbr(r[13]), remis: nbr(r[14]), difference: nbr(r[15]), sans_prix: nbr(r[16]),
      note: String(r[17] || ''), fait_le: phTexte_(r[18]), fichier_id: String(r[20] || ''), cid: String(r[22] || ''), annule: estVrai_(r[23]),
      depose: nbr(r[24]), depose_pour: String(r[25] || ''), depose_par: String(r[26] || ''), bureau: nbr(r[27]), bureau_qui: String(r[28] || ''), main: nbr(r[29]), main_qui: String(r[30] || '') };
  });
}
/** Pour le téléphone du camion : rapports d'aujourd'hui et des 7 jours d'avant (faits ou non), pour envoyer ceux qui manquent (propriétaire, 26/11/2026). */
function camRapportsTel_(code, ops) {
  var raps = camRapports_(3000).filter(function (r) { return r.camion === code && !r.annule; });
  return [0, -1, -2, -3, -4, -5, -6, -7].map(function (n) { return msgJour_(n); }).map(function (d) {
    var r = raps.filter(function (x) { return x.date === d; })[0], t = camTotauxJour_(ops, code, d);
    return { date: d, fait: !!r, employes: r ? r.employes : '', remis: r ? r.remis : '', fait_le: r ? r.fait_le : '', ops: t.nb + (t.charge > 0 ? 1 : 0) + (t.paiements > 0 ? 1 : 0) + (t.achats > 0 ? 1 : 0), totaux: t };
  });
}
function camRapport_(app, p) {
  if (app.role !== 'camion' || !app.camion) throw new UserError('Réservé au téléphone d\'un camion.', 'FORBIDDEN');
  var cam = app.camion, cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) throw new UserError('Rapport sans identifiant.');
  var date = String(p.date || ''), auj = msgJour_(0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > auj || date < msgJour_(-7)) throw new UserError('Date du rapport invalide.');
  var employes = String(p.employes || '').trim().slice(0, 150);
  if (!employes) throw new UserError('Écrivez les employés du camion.');
  var detail = ['depose', 'bureau', 'main'].some(function (k) { return p[k] !== undefined && p[k] !== null; }), remis, ou = { depose: '', depose_pour: '', depose_par: '', bureau: '', bureau_qui: '', main: '', main_qui: '' };
  if (detail) {   // téléphone m1.27 : trois endroits possibles, chacun avec le nom de la personne qui a l'argent
    var mt = function (k, quoi) { var v = String(p[k] === undefined || p[k] === null ? '' : p[k]).trim(); if (v === '' || v === '0') return 0; var x = phNombre_(v); if (x === '') throw new UserError(quoi + ' : montant illisible. Écrivez seulement les chiffres.'); return Number(x); };
    var nom = function (k) { return String(p[k] || '').trim().replace(/\s+/g, ' ').slice(0, 60); };
    ou.depose = mt('depose', 'Dépôt à la banque'); ou.bureau = mt('bureau', 'Argent remis au bureau'); ou.main = mt('main', 'Argent gardé en main');
    if (ou.depose > 0) {
      ou.depose_pour = reseau_().benef.indexOf(String(p.depose_pour)) >= 0 ? String(p.depose_pour) : 'Autre'; ou.depose_par = nom('depose_par');
      if (!ou.depose_par) throw new UserError('Écrivez le nom de la personne qui a fait le dépôt.');
      if (!String(p.photo || '')) throw new UserError('Il faut la photo du bordereau de dépôt.');
    }
    if (ou.bureau > 0) { ou.bureau_qui = nom('bureau_qui'); if (!ou.bureau_qui) throw new UserError('Écrivez le nom de la personne du bureau qui a reçu l\'argent.'); }
    if (ou.main > 0) { ou.main_qui = nom('main_qui'); if (!ou.main_qui) throw new UserError('Écrivez le nom de la personne qui garde l\'argent.'); }
    remis = Math.round((ou.depose + ou.bureau + ou.main) * 100) / 100;
  } else {
    var rs = String(p.remis === undefined || p.remis === null ? '' : p.remis).trim(); remis = rs === '0' ? '0' : phNombre_(rs);
    if (remis === '') throw new UserError('Argent remis illisible. Écrivez seulement les chiffres (0 si rien).');
    remis = Number(remis);
  }
  var photo = String(p.photo || ''), m = photo.match(/^data:image\/jpeg;base64,(.+)$/), octets = null;
  if (photo && !m) throw new UserError('Photo invalide.');
  if (m) { octets = Utilities.base64Decode(m[1]); if (octets.length > 3000000) throw new UserError('Photo trop lourde.'); }
  var recu = new Date(), fait = new Date(Number(p.pris_ms) || 0);
  if (!(fait.getTime() > 0) || fait.getTime() > recu.getTime() + 10 * 60000) fait = recu;
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var deja = camRapports_(3000).filter(function (r) { return r.camion === cam.code && r.date === date && !r.annule; })[0];
    if (deja) { if (deja.cid === cid) return { recu: true, deja: true, cid: cid }; throw new UserError('Le rapport du ' + date.split('-').reverse().join('/') + ' est déjà fait pour ce camion. Pour le corriger, prévenez la direction.', 'DEJA'); }
    var t = camTotauxJour_(camOps_(8000), cam.code, date), fid = '';
    if (octets) {
      var f = phDossier_({ code: 'CAM' + cam.code, nom: cam.nom }, date, 'CAM', 'RRD – Camions (app, privé)').createFile(Utilities.newBlob(octets, 'image/jpeg', 'CAM' + cam.code + '_rapport_' + date + '.jpg'));
      f.setDescription('Rapport du jour (application RRD) — ' + cam.nom + ' — ' + date + ' — ' + cid); fid = f.getId();
    }
    var sh = camFeuille_(CRP_ONGLET, CRP_ENTETES), id = 'RC' + date.replace(/-/g, '').slice(2) + '-' + cam.code + '-' + sh.getLastRow();
    camEntetes_(sh, CRP_ENTETES);
    sh.appendRow([id, date, cam.code, employes, t.charge, t.livre, t.nb, t.montant, t.recu, t.credit, t.paiements, t.achats, Object.keys(t.autres).map(function (k) { return k + ' : ' + t.autres[k]; }).join(' ; '),
      t.attendu, remis, Math.round((t.attendu - remis) * 100) / 100, t.sans_prix, String(p.note || '').slice(0, 300), Utilities.formatDate(fait, TZ, 'yyyy-MM-dd HH:mm:ss'), Utilities.formatDate(recu, TZ, 'yyyy-MM-dd HH:mm:ss'), fid, app.id, cid, '',
      ou.depose, ou.depose_pour, ou.depose_par, ou.bureau, ou.bureau_qui, ou.main, ou.main_qui, t.tr_envoye, t.tr_recu]);
    if (detail) try {
      argEntrees_('CAM:' + cam.code, cam.nom, date, id, [{ lieu: 'depot', montant: ou.depose, tenu_par: ou.depose_par, pour: ou.depose_pour }, { lieu: 'bureau', montant: ou.bureau, tenu_par: ou.bureau_qui }, { lieu: 'main', montant: ou.main, tenu_par: ou.main_qui }], app.id, fid);
    } catch (e) { console.error(e && e.stack || e); }   // le rapport est déjà enregistré : le registre d'argent ne doit pas le faire échouer
    return { recu: true, cid: cid, id: id };
  } finally { lock.releaseLock(); }
}
function camRapportAnnuler_(ctx, p) {
  var motif = String(p.motif || '').trim().slice(0, 150);
  if (!motif) throw new UserError('Écrivez la raison.');
  var r = camRapports_(3000).filter(function (x) { return x.id === String(p.id || ''); })[0];
  if (!r) throw new UserError('Rapport introuvable.');
  if (r.annule) throw new UserError('Déjà annulé.');
  var sh = ss_().getSheetByName(CRP_ONGLET);
  sh.getRange(r.ligne, CRP_ENTETES.indexOf('annule') + 1).setValue('oui');
  sh.getRange(r.ligne, CRP_ENTETES.indexOf('note') + 1).setValue((r.note ? r.note + ' ; ' : '') + 'Annulé le ' + maintenant_() + ' par ' + ctx.nom + ' : ' + motif);
  journal_(ctx, 'camion-rapport-annule', r.id + ' : ' + motif);
  return camListe_(p.vue || {});
}
/** Rapports du jour pour le tableau de bord et le résumé du soir : un par camion et par jour où il y a eu une opération ou un rapport. */
function camRapportsVue_(du, au, filtre) {
  var ops = camOps_(8000), raps = camRapports_(3000).filter(function (r) { return !r.annule; }), noms = {}, cles = {}, out = [];
  camions_().forEach(function (c) { noms[c.code] = c.nom; });
  var garder = function (cam, d) { return d >= du && d <= au && (filtre ? cam === filtre : cam !== CAM_TEST); };
  ops.forEach(function (o) { if (!o.annule && garder(o.camion, o.date)) cles[o.date + '|' + o.camion] = 1; });
  raps.forEach(function (r) { if (garder(r.camion, r.date)) cles[r.date + '|' + r.camion] = 1; });
  Object.keys(cles).sort().reverse().forEach(function (k) {
    var d = k.split('|')[0], cam = k.split('|')[1], r = raps.filter(function (x) { return x.date === d && x.camion === cam; })[0], t = camTotauxJour_(ops, cam, d);
    out.push({ date: d, camion: cam, camion_nom: noms[cam] || cam, totaux: t, fait: !!r, id: r ? r.id : '', employes: r ? r.employes : '', remis: r ? r.remis : '', fait_le: r ? r.fait_le : '', note: r ? r.note : '', fichier: r ? r.fichier_id : '',
      difference: r ? Math.round((t.attendu - r.remis) * 100) / 100 : '', change: !!r && (r.attendu !== t.attendu || r.livre !== t.livre),
      ou: r && (r.depose !== '' || r.bureau !== '' || r.main !== '') ? { depose: r.depose || 0, depose_pour: r.depose_pour, depose_par: r.depose_par, bureau: r.bureau || 0, bureau_qui: r.bureau_qui, main: r.main || 0, main_qui: r.main_qui } : null });
  });
  return out;
}

/* ============================ Livraisons suggérées aux chauffeurs (m1.30 ; m1.32 : sans tournée, 27/11/2026) ============================
 * Demande du propriétaire (27/11/2026) : suggérer automatiquement aux chauffeurs les clients à livrer. Ce ne sont que des suggestions :
 * le bureau ne donne pas d'arrêts, le chauffeur n'est pas obligé de les suivre. Le bureau voit la même liste (onglet « À livrer »).
 * - L'historique vient du classeur « VRAC 2025 » (lecture seule, autorisée par le propriétaire le 27/11/2026) et des livraisons tapées
 *   dans l'application. Une même journée de livraison écrite aux deux endroits n'est comptée qu'une fois.
 * - Un nom écrit dans le classeur n'est relié à un client que s'il est écrit pareil, ou si l'onglet « Noms VRAC 2025 » le dit (avec sa
 *   source). Tout autre nom reste « à relier » : l'application ne devine jamais.
 * - Proposition = dernière livraison + rythme habituel (médiane des écarts entre les 9 derniers jours de livraison). Il faut au moins
 *   3 jours de livraison. C'est une estimation d'après le passé, jamais une commande : rien n'est créé ni envoyé tout seul.
 * - Nos stations : le stock estimé (onglet Stock) sert aussi, quand il est récent et sans alerte.
 * - Le téléphone du camion demande la liste à part (action camSuggestions), pour que l'ouverture reste rapide. */
var VRAC_ID = '1QVbTKGJvmli42yVcrurSZ22nazxweBBYvjLOalmYsMs';
var VRAC_JOURS = 200;        // on lit les mois qui touchent les 200 derniers jours
var VNM_ONGLET = 'Noms VRAC 2025', VNM_ENTETES = ['nom_ecrit', 'client_id', 'source', 'ajoute_le', 'ajoute_par'];
var VNM_PROP = 'liste du propriétaire (noms confirmés pour le rappel d\'encaissement, 11/2026)', VNM_NOTE = 'note du client dans « Clients camion » (26/11/2026)';
var VNM_DEFAUT = [   // seulement des noms déjà confirmés ; le reste est montré « à relier »
  ['Red Rebel Brochette', 'K1', VNM_PROP], ['Red Rebel 32', 'K2', VNM_PROP], ['RRDDED', 'K3', VNM_NOTE], ['Red Rebel 83', 'K5', VNM_PROP],
  ['Jules Daves', 'K8', VNM_NOTE], ['Jules 38', 'K9', VNM_NOTE], ['Esmatech 61', 'K11', VNM_PROP],
  ['Esmatech 65', 'K12', VNM_PROP], ['Esmatech 63', 'K12', VNM_PROP], ['Esmatech Diquini', 'K12', VNM_PROP],
  ['Esmatech 75', 'K13', VNM_PROP], ['Esmatech 79', 'K13', VNM_PROP], ['Esmatech Mahotière 75', 'K13', 'même nom, autre orthographe de Mahotier'],
  ['Esmatech 93', 'K14', VNM_PROP], ['Esmatech 91', 'K14', VNM_PROP], ['Esmatech 53', 'K38', VNM_NOTE],
  ['Supremo', 'K16', VNM_NOTE], ['Louco', 'K17', VNM_PROP], ['Louco Sapoti', 'K17', VNM_PROP], ['Louko Sapoti', 'K17', VNM_PROP],
  ['Jeanty', 'K19', VNM_NOTE], ['Jeanty Propane', 'K19', VNM_PROP], ['Black', 'K20', VNM_NOTE], ['Tipa Tipa', 'K21', VNM_NOTE],
  ['Ti pa ti pa', 'K21', 'même nom, écrit avec des espaces'], ['Saloto', 'K39', VNM_NOTE]];
var SUG_MIN = 3;             // jours de livraison qu'il faut pour parler d'un rythme
var SUG_AVANT = 2;           // « bientôt » : prévu dans 2 jours ou moins
var SUG_ARRET = 3;           // plus de 3 fois le rythme (et plus de 30 jours) sans livraison : le client ne commande plus
var SUG_STOCK = 2;           // nos stations : à livrer quand il reste 2 jours de gaz ou moins (estimation)
var SUG_HEURE_DEMAIN = 18;   // le chauffeur voit les suggestions du lendemain à partir de 18 h, ou dès son rapport du jour

function vracNorm_(s) {   // « Suprême  » = « supreme », « C. Jean » = « c jean »
  var t = String(s || '').toLowerCase().replace(/[̀-ͯ]/g, ''), de = 'àâäáãéèêëíìîïóòôöõúùûüçñ', vers = 'aaaaaeeeeiiiiooooouuuucn', o = '';
  for (var i = 0; i < t.length; i++) { var k = de.indexOf(t.charAt(i)); o += k < 0 ? t.charAt(i) : vers.charAt(k); }
  return o.replace(/[^a-z0-9]+/g, ' ').replace(/^ +| +$/g, '');
}
function vracNb_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  var n = Number(String(v === null || v === undefined ? '' : v).replace(/[\s  ]/g, '').replace(',', '.'));
  return isFinite(n) ? n : 0;
}
function vracMois_(texte) {   // « Pour le mois de novembre2026 » → « 2026-11 » ; '' si illisible
  var m = /(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre) ?(\d{4})/.exec(vracNorm_(texte));
  if (!m) return '';
  var k = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'].indexOf(m[1]) + 1;
  return m[2] + '-' + (k < 10 ? '0' : '') + k;
}
function sugMs_(d) { return Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))); }
function sugJours_(a, b) { return Math.round((sugMs_(b) - sugMs_(a)) / 864e5); }   // nombre de jours de a à b
function sugPlus_(d, n) { return new Date(sugMs_(d) + n * 864e5).toISOString().slice(0, 10); }
function sugMediane_(l) { var t = l.slice().sort(function (a, b) { return a - b; }), n = t.length; return n % 2 ? t[(n - 1) / 2] : (t[n / 2 - 1] + t[n / 2]) / 2; }

/** Livraisons écrites dans le classeur VRAC 2025 : { noms: { nom normalisé: { ecrit, j: { date: gallons du jour } } }, onglets, lu_le, erreur } (gardé 3 h). */
function vracLire_(force) {
  var cache = CacheService.getScriptCache(), c = force ? null : cache.get('vrac_hist_v1');
  if (c) return JSON.parse(c);
  var out = { lu_le: maintenant_(), onglets: [], noms: {}, erreur: '' };
  if (!liensRrd_()) return out;   // m1.58 : classeur VRAC de RRD
  try {
    var auj = msgJour_(0), limite = msgJour_(-VRAC_JOURS).slice(0, 7);
    SpreadsheetApp.openById(VRAC_ID).getSheets().forEach(function (sh) {
      if (sh.isSheetHidden()) return;
      var n = sh.getLastRow(); if (n < 8) return;
      var m = vracMois_(sh.getRange(3, 1).getDisplayValue());
      if (!m || m < limite || m > auj.slice(0, 7)) return;
      var fin = Number(sugPlus_(sugPlus_(m + '-28', 4).slice(0, 8) + '01', -1).slice(8, 10));   // dernier jour du mois
      var jour = 0, nb = 0, dernier = '';
      sh.getRange(7, 1, n - 6, 6).getValues().forEach(function (r) {
        var j = r[0] instanceof Date ? r[0].getDate() : vracNb_(r[0]);
        if (j >= 1 && j <= 31 && j === Math.floor(j)) jour = j;
        var cli = String(r[2] || '').replace(/\s+/g, ' ').replace(/^ | $/g, ''), gal = vracNb_(r[5]) || (vracNb_(r[3]) + vracNb_(r[4])), k = vracNorm_(cli);
        if (!k || !(gal > 0) || !jour || jour > fin || /^total/.test(k)) return;
        var d = m + '-' + (jour < 10 ? '0' : '') + jour;
        if (d > auj) return;
        var f = out.noms[k] = out.noms[k] || { ecrit: cli, j: {} };
        f.j[d] = Math.round(((f.j[d] || 0) + gal) * 10) / 10;
        nb++; if (d > dernier) dernier = d;
      });
      out.onglets.push({ nom: String(sh.getName()).replace(/^ +| +$/g, ''), mois: m, livraisons: nb, dernier: dernier });
    });
    out.onglets.sort(function (a, b) { return a.mois < b.mois ? -1 : a.mois > b.mois ? 1 : 0; });
  } catch (e) { out.erreur = String((e && e.message) || e); }
  if (!out.erreur) try { cache.put('vrac_hist_v1', JSON.stringify(out), 10800); } catch (e2) { }
  return out;
}
function vracFeuille_() {
  return camFeuille_(VNM_ONGLET, VNM_ENTETES, VNM_DEFAUT.map(function (a) { return [a[0], a[1], a[2], maintenant_(), 'Claude (demande du propriétaire, 27/11/2026)']; }));
}
function vracAlias_() {   // { nom normalisé: id du client }
  var o = {};
  camLignes_(vracFeuille_(), 2).forEach(function (r) { var k = vracNorm_(r[0]), id = String(r[1] || '').replace(/\s/g, ''); if (k && id) o[k] = id; });
  return o;
}
/** Jours de livraison de chaque client (classeur + application) et noms du classeur qui ne sont reliés à aucun client. */
function sugHistorique_(clients, ops, force) {
  var vr = vracLire_(force), alias = vracAlias_(), parNom = {}, existe = {}, par = {}, aRelier = [];
  clients.forEach(function (c) { if (c.id !== CCL_DEFAUT) { existe[c.id] = 1; parNom[vracNorm_(c.nom)] = c.id; } });
  Object.keys(vr.noms).forEach(function (k) {
    var f = vr.noms[k], id = existe[alias[k]] ? alias[k] : parNom[k], ds = Object.keys(f.j).sort();
    if (!id) { var g = 0; ds.forEach(function (d) { g += f.j[d]; }); aRelier.push({ ecrit: f.ecrit, n: ds.length, gallons: Math.round(g), dernier: ds[ds.length - 1] }); return; }
    var p = par[id] = par[id] || {};
    ds.forEach(function (d) { p[d] = Math.round(((p[d] || 0) + f.j[d]) * 10) / 10; });
  });
  var app = {};
  ops.forEach(function (o) {
    if (o.annule || o.genre !== 'livraison' || o.camion === CAM_TEST || !existe[o.client_id] || !(Number(o.gallons) > 0)) return;
    var a = app[o.client_id] = app[o.client_id] || {}; a[o.date] = Math.round(((a[o.date] || 0) + Number(o.gallons)) * 10) / 10;
  });
  Object.keys(app).forEach(function (id) { var p = par[id] = par[id] || {}; Object.keys(app[id]).forEach(function (d) { p[d] = Math.max(p[d] || 0, app[id][d]); }); });
  aRelier.sort(function (a, b) { return a.dernier < b.dernier ? 1 : a.dernier > b.dernier ? -1 : b.n - a.n; });
  return { par: par, a_relier: aRelier, source: { lu_le: vr.lu_le, onglets: vr.onglets, erreur: vr.erreur } };
}
/** Le rythme d'un client d'après ses jours de livraison { date: gallons }. statut : peu | arret | retard | bientot | plus_tard. */
function sugCalcul_(jours, auj) {
  var ds = Object.keys(jours || {}).sort(), rec = ds.slice(-9), n = rec.length, dernier = n ? rec[n - 1] : '';
  if (n < SUG_MIN) return { n: ds.length, dernier: dernier, statut: 'peu' };
  var ecarts = [], i; for (i = 1; i < n; i++) ecarts.push(sugJours_(rec[i - 1], rec[i]));
  var rythme = Math.max(1, sugMediane_(ecarts)), gal = sugMediane_(rec.map(function (d) { return jours[d]; }));
  var prochaine = sugPlus_(dernier, Math.round(rythme)), retard = sugJours_(prochaine, auj), depuis = sugJours_(dernier, auj);
  return { n: ds.length, utilises: n, du: rec[0], dernier: dernier, depuis: depuis, rythme: Math.round(rythme * 10) / 10, gallons: Math.round(gal), prochaine: prochaine, retard: retard,
    statut: depuis > Math.max(30, SUG_ARRET * rythme) ? 'arret' : retard >= 0 ? 'retard' : retard >= -SUG_AVANT ? 'bientot' : 'plus_tard' };
}
/** Stock estimé de nos stations, réduit à ce qu'il faut pour les suggestions (gardé 1 h : le calcul complet est lent). */
function sugStock_(force) {
  var cache = CacheService.getScriptCache(), c = force ? null : cache.get('sug_stock_v1');
  if (c) return JSON.parse(c);
  var o = {};
  try { stockEstime_().stations.forEach(function (s) { o[s.code] = { stock: s.stock, pct: s.pct, vente_jour: s.vente_jour || 0, dernier: s.dernier || '', alerte: s.alerte || '' }; }); } catch (e) { return o; }
  try { cache.put('sug_stock_v1', JSON.stringify(o), 3600); } catch (e2) { }
  return o;
}
/** Ce que lit le calcul (une seule fois, même pour deux jours). */
function sugDonnees_(force) {
  var clients = camClients_(), ops = camOps_(8000);
  return { clients: clients, h: sugHistorique_(clients, ops, force), soldes: camSoldes_(clients, ops), stock: sugStock_(force) };
}
/** Le calcul commun au bureau et aux chauffeurs : clients à livrer le jour « cible » (aujourd'hui par défaut) ou dans les 2 jours qui suivent,
 *  avec ce que le calcul a utilisé. Pour demain, le rythme et le stock sont comptés jusqu'à demain. */
function sugCalculer_(force, cible, donnees) {
  var auj = cible || msgJour_(0), dn = donnees || sugDonnees_(force), clients = dn.clients, h = dn.h, soldes = dn.soldes, stock = dn.stock;
  var liste = [], peu = [], arret = [], plusTard = 0, total = 0;
  clients.forEach(function (c) {
    if (c.id === CCL_DEFAUT || !c.actif) return;
    var s = sugCalcul_(h.par[c.id], auj), f = soldes[c.id];
    total += s.n;
    s.id = c.id; s.nom = c.nom; s.groupe = c.groupe; s.station = c.station; s.motif = 'rythme';
    s.solde = f && (f.depart !== null || f.credit || f.paye) ? f.solde : null;
    var st = c.station ? stock[c.station] : null;
    if (st) {
      if (st.alerte) s.stock = { fiable: false, raison: 'le calcul du stock a une alerte (onglet Stock)' };
      else if (!(st.vente_jour > 0)) s.stock = { fiable: false, raison: 'pas de ventes récentes dans les rapports' };
      else if (!st.dernier || st.dernier < msgJour_(-2)) s.stock = { fiable: false, raison: 'dernier rapport de la station : ' + (st.dernier ? st.dernier.split('-').reverse().join('/') : 'aucun') };
      else {   // jours de gaz qui restent le jour cible : stock au dernier rapport ÷ ventes moyennes, moins les jours écoulés depuis ce rapport
        var jr = Math.max(0, Math.floor(st.stock / st.vente_jour) - Math.max(0, sugJours_(st.dernier, auj)));
        s.stock = { fiable: true, gallons: st.stock, pct: st.pct, vente_jour: st.vente_jour, jours: jr, au: st.dernier, cible: auj };
        if (jr <= SUG_STOCK) { s.statut = 'retard'; s.motif = 'stock'; }
        else if (jr <= SUG_STOCK + 2 && s.statut !== 'retard') { s.statut = 'bientot'; s.motif = 'stock'; }
      }
    }
    if (s.statut === 'retard' || s.statut === 'bientot') liste.push(s);
    else if (s.statut === 'peu') peu.push({ id: c.id, nom: c.nom, n: s.n, dernier: s.dernier });
    else if (s.statut === 'arret') arret.push({ id: c.id, nom: c.nom, dernier: s.dernier, depuis: s.depuis, rythme: s.rythme });
    else plusTard++;
  });
  var rang = function (s) { return s.statut === 'retard' ? 0 : 1; };
  liste.sort(function (a, b) { return rang(a) - rang(b) || (b.retard === undefined ? -999 : b.retard) - (a.retard === undefined ? -999 : a.retard) || (a.nom.toLowerCase() < b.nom.toLowerCase() ? -1 : 1); });
  return { aujourdhui: auj, calcule_le: maintenant_(), liste: liste, plus_tard: plusTard, peu: peu, arret: arret, a_relier: h.a_relier, source: h.source, livraisons: total, clients: clients };
}
/** Tableau de bord, onglet « À livrer ». */
function sugListe_(p) {
  var r = sugCalculer_(!!(p && p.actualiser));
  r.clients = r.clients.filter(function (c) { return c.actif && c.id !== CCL_DEFAUT; }).map(function (c) { return { id: c.id, nom: c.nom }; })
    .sort(function (a, b) { return a.nom.toLowerCase() < b.nom.toLowerCase() ? -1 : 1; });
  r.devise = CURRENCY; r.reglages = { min: SUG_MIN, avant: SUG_AVANT, stock_jours: SUG_STOCK };
  return r;
}
/** Téléphone d'un camion : la même liste, sans les montants, comme suggestion ; pour aujourd'hui et pour demain.
 *  Le téléphone montre celle de demain à partir de 18 h (heure d'Haïti) ou dès que le rapport du jour est fait (propriétaire, 27/11/2026). */
function sugPourCamion_(app) {
  if (app.role !== 'camion' || !app.camion) throw new UserError('Réservé au téléphone d\'un camion.', 'FORBIDDEN');
  var dn = sugDonnees_(false), auj = msgJour_(0), dem = msgJour_(1);
  var court = function (r) {
    return { date: r.aujourdhui, liste: r.liste.map(function (s) {
      return { id: s.id, nom: s.nom, statut: s.statut, motif: s.motif, retard: s.retard, prochaine: s.prochaine, dernier: s.dernier, depuis: s.depuis, rythme: s.rythme, gallons: s.gallons,
        stock_jours: s.motif === 'stock' ? s.stock.jours : null };
    }) };
  };
  return { calcule_le: maintenant_(), lu_le: dn.h.source.lu_le, heure_demain: SUG_HEURE_DEMAIN, jours: [court(sugCalculer_(false, auj, dn)), court(sugCalculer_(false, dem, dn))] };
}
/** Le bureau relie un nom écrit dans le classeur VRAC 2025 à un client de l'application. */
function vracRelier_(ctx, p) {
  var k = vracNorm_(p.ecrit), id = String(p.client_id || '');
  var c = camClients_().filter(function (x) { return x.id === id && x.id !== CCL_DEFAUT; })[0], vr = vracLire_();
  if (!k || !vr.noms[k]) throw new UserError('Ce nom n\'est pas dans le classeur VRAC 2025. Actualisez la page.');
  if (!c) throw new UserError('Choisissez le client.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (vracAlias_()[k]) throw new UserError('Ce nom est déjà relié. Pour le changer, corrigez l\'onglet « ' + VNM_ONGLET + ' ».');
    vracFeuille_().appendRow([vr.noms[k].ecrit, c.id, 'Bureau, tableau de bord : ' + ctx.nom, maintenant_(), ctx.nom]);
    journal_(ctx, 'vrac-nom-relie', vr.noms[k].ecrit + ' → ' + c.id + ' ' + c.nom);
  } finally { lock.releaseLock(); }
  return sugListe_({});
}

/* ============================ Chat en direct (m1.33, 27/11/2026) ============================
 * Demande du propriétaire (27/11/2026) : un chat en direct dans l'application entre stations, camions, direction et comptabilité.
 * Les messages passent par la base Firebase du projet (« Realtime Database »), pas par ce serveur. Chaque téléphone a une identité
 * anonyme Firebase ; la base n'accepte que les identités inscrites dans sa liste « membres », et cette liste n'est écrite que par le
 * relais « RRD Notifications » (avec le compte Google du propriétaire, sans clé secrète). Ici, le serveur vérifie le code du téléphone
 * et note qui est qui dans l'onglet « Chat (membres) » ; le relais recopie cet onglet dans la base et retire les téléphones désactivés.
 * Qui parle sous quel nom : une station = la station ; un camion = le camion ; direction et comptabilité = la personne du code. */
var CHM_ONGLET = 'Chat (membres)';
var CHM_ENTETES = ['uid', 'code', 'nom', 'role', 'appareil', 'demande_le', 'actif', 'base', 'base_le'];
function chatMoi_(app) {
  if (app.role === 'transferts') throw new UserError('Le chat n\'est pas encore ouvert aux agents de transfert.', 'FORBIDDEN');
  if (app.role === 'camion') return { code: 'CAM-' + app.camion.code, nom: app.camion.nom, role: 'camion' };
  var act = String(app.ligne.code_activation || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (app.role === 'management') return { code: act, nom: String(app.ligne.nom || '').trim() || 'Direction', role: 'direction' };
  if (app.role === 'accounting') return { code: act, nom: String(app.ligne.nom || '').trim() || 'Comptabilité', role: 'compta' };
  return { code: String(app.station.code).toUpperCase().replace(/[^A-Z0-9-]/g, ''), nom: String(app.station.nom), role: 'station' };
}
/** Le téléphone donne son identité Firebase ; on l'inscrit (ou on la garde) et on réveille le relais. */
function chatEntrer_(app, p) {
  if (!reseau_().chat) throw new UserError('Le chat n\'est pas encore ouvert pour ce réseau.');   // m1.58
  var uid = String(p.uid || '').trim(), moi = chatMoi_(app), act = String(app.ligne.code_activation || '');
  if (!/^[A-Za-z0-9]{20,40}$/.test(uid)) throw new UserError('Identité du chat invalide.');
  if (!moi.code) throw new UserError('Code du téléphone illisible.');
  var lock = LockService.getScriptLock(), change = false; lock.waitLock(20000);
  try {
    var sh = camFeuille_(CHM_ONGLET, CHM_ENTETES), l = camLignes_(sh, CHM_ENTETES.length), deja = 0;
    l.forEach(function (r, i) {
      var u = String(r[0]), memeTel = String(r[4]) === act, actif = estVrai_(r[6]);
      if (u === uid) {
        deja = i + 2;
        if (!actif || String(r[1]) !== moi.code || String(r[2]) !== moi.nom || String(r[3]) !== moi.role || !memeTel) {
          sh.getRange(i + 2, 2, 1, 6).setValues([[moi.code, moi.nom, moi.role, act, maintenant_(), 'oui']]); change = true;
        }
      } else if (memeTel && actif) { sh.getRange(i + 2, 7).setValue('non'); change = true; }   // ancienne identité du même téléphone (application réinstallée)
    });
    if (!deja) { sh.appendRow([uid, moi.code, moi.nom, moi.role, act, maintenant_(), 'oui', '', '']); change = true; }
  } finally { lock.releaseLock(); }
  if (change) chatReveiller_();
  var r = camLignes_(camFeuille_(CHM_ONGLET, CHM_ENTETES), CHM_ENTETES.length).filter(function (x) { return String(x[0]) === uid; })[0];
  return { code: moi.code, nom: moi.nom, role: moi.role, inscrit: !!r && String(r[7]) === 'present' };
}
function chatReveiller_() {
  try {
    var url = prop_('PUSH_RELAIS_URL');
    if (url) UrlFetchApp.fetch(url, { method: 'post', payload: JSON.stringify({ action: 'chatMembres' }), contentType: 'text/plain', muteHttpExceptions: true });
  } catch (e) { }
}

/* Notifications du chat (m1.34, propriétaire 27/11/2026) : après un message, le téléphone le signale ici ; on note une ligne dans
 * « Chat (alertes) » (qui, à qui, quelle conversation — jamais le texte du message) et on réveille le relais, qui pousse la notification
 * aux téléphones visés, même application fermée. Message privé : l'autre personne. Général : tout le monde, seulement quand la
 * direction écrit (pour ne pas faire sonner tous les téléphones à chaque message). */
var CHA_ONGLET = 'Chat (alertes)', CHA_ENTETES = ['id', 'le', 'de', 'de_nom', 'cible', 'conv', 'appareil', 'pousse_le', 'pousse_a'];
function chatSignal_(app, p) {
  if (!reseau_().chat) return { alerte: false };   // m1.58
  var moi = chatMoi_(app), conv = String(p.conv || ''), cible;
  if (conv === 'general') { if (moi.role !== 'direction') return { alerte: false }; cible = 'TOUS'; }
  else {
    var parts = conv.split('__');
    if (parts.length !== 2 || parts.indexOf(moi.code) < 0 || parts[0] === parts[1] || !/^[A-Z0-9-]{2,30}$/.test(parts[0] + parts[1])) throw new UserError('Conversation inconnue.');
    cible = parts[0] === moi.code ? parts[1] : parts[0];
  }
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = camFeuille_(CHA_ONGLET, CHA_ENTETES), n = sh.getLastRow(), deja = false;
    if (n >= 2) sh.getRange(Math.max(2, n - 49), 1, Math.min(50, n - 1), CHA_ENTETES.length).getValues().forEach(function (r) {
      if (String(r[2]) === moi.code && String(r[5]) === conv && !String(r[7] || '').trim()) deja = true;   // une alerte pas encore partie suffit
    });
    if (!deja) sh.appendRow(['CA-' + Utilities.formatDate(new Date(), TZ, 'yyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 90 + 10), maintenant_(), moi.code, moi.nom, cible, conv, String(app.ligne.code_activation || ''), '', '']);
  } finally { lock.releaseLock(); }
  try {
    var url = prop_('PUSH_RELAIS_URL');
    if (url) UrlFetchApp.fetch(url, { method: 'post', payload: JSON.stringify({ action: 'chatAlertes' }), contentType: 'text/plain', muteHttpExceptions: true });
  } catch (e) { }
  return { alerte: true };
}

/* ============================ Demandes « ouvrir une station » (site redrebel.us, m1.36, 27/11/2026) ============================
 * Demande de la direction (27/11/2026) : au lieu d'appeler, les personnes qui veulent ouvrir une station de remplissage remplissent
 * un formulaire sur le site. Chaque demande devient une ligne de l'onglet « Demandes station (site) » ; la direction les voit dans
 * l'onglet « 📝 Demandes » du tableau de bord. Le formulaire est public : textes coupés, pas de formule possible dans la feuille,
 * piège à robots, et au plus 30 demandes par heure en tout. */
var DMS_ONGLET = 'Demandes station (site)';
var DMS_ENTETES = ['id', 'recu_le', 'nom', 'telephone', 'email', 'ville', 'terrain', 'delai', 'message', 'langue', 'statut', 'suivi_par', 'suivi_le', 'note'];
var DMS_TERRAIN = { oui: 'oui, terrain ou local trouvé', cherche: 'je cherche encore', non: 'pas encore' };
var DMS_DELAI = { vite: 'dans les 3 mois', annee: 'dans l\'année', plus: 'plus tard / je me renseigne' };
var DMS_STATUTS = ['nouvelle', 'contactée', 'classée'];
function dmsTexte_(v, max) {
  var s = String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^ | $/g, '').slice(0, max);
  return /^[=+\-@]/.test(s) ? '’' + s : s;   // jamais de formule dans la feuille
}
/* m1.55 (propriétaire 30/11/2026) : un courriel à info@redrebel.us pour chaque nouveau formulaire du site
 * (ouvrir une station, livraison en vrac, candidature). Texte simple ; « Répondre » va à la personne si elle a donné un courriel ;
 * le CV est joint. Un échec d'envoi n'empêche jamais d'enregistrer la demande (il est noté dans le journal d'exécution). */
var SITE_COURRIEL = 'info@redrebel.us';
var SITE_LANGUES = { fr: 'français', ht: 'créole', en: 'anglais' };
function siteCourriel_(sujet, lignes, replyTo, pieces) {
  try {
    var corps = lignes.filter(function (l) { return l && l[1] !== undefined && l[1] !== null && String(l[1]).trim() !== ''; })
      .map(function (l) { return l[0] + ' : ' + String(l[1]).replace(/\r/g, '').replace(/^\u2019/, ''); }).join('\n');
    var o = { to: SITE_COURRIEL, subject: String(sujet).replace(/[\r\n]+/g, ' ').slice(0, 180), name: 'Site redrebel.us',
      body: corps + '\n\n—\nEnregistré dans la feuille privée et visible dans l\'application RRD (tableau de bord de la direction).\nCe courriel est envoyé automatiquement à chaque nouveau formulaire du site.' };
    if (replyTo && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(replyTo)) o.replyTo = replyTo;
    if (pieces && pieces.length) o.attachments = pieces;
    MailApp.sendEmail(o);
  } catch (e) { console.error('courriel du site : ' + (e && e.stack || e)); }
}
/** À lancer une fois dans l'éditeur (le propriétaire accepte l'autorisation « envoyer des courriels ») : envoie un courriel d'essai. */
function testerCourrielSite() {
  siteCourriel_('Essai — courriels des formulaires du site', [['Message', 'Essai : les nouveaux formulaires du site arriveront ici.'], ['Envoyé le', maintenant_()]]);
  return 'Courriel d\'essai envoyé à ' + SITE_COURRIEL;
}
function demandeStation_(p) {
  if (String(p.site || '').trim()) return { recu: true };   // champ caché rempli : robot, on ne garde rien
  var nom = dmsTexte_(p.nom, 80), tel = dmsTexte_(p.telephone, 30), mail = dmsTexte_(p.email, 80), ville = dmsTexte_(p.ville, 80), msg = dmsTexte_(p.message, 1000);
  var terrain = DMS_TERRAIN[String(p.terrain || '')] || '', delai = DMS_DELAI[String(p.delai || '')] || '', langue = ['fr', 'ht', 'en'].indexOf(String(p.langue)) >= 0 ? String(p.langue) : 'fr';
  if (nom.length < 2) throw new UserError('nom', 'INVALIDE');
  if (String(tel).replace(/[^0-9]/g, '').length < 8) throw new UserError('telephone', 'INVALIDE');
  if (ville.length < 2) throw new UserError('ville', 'INVALIDE');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail.replace(/^’/, ''))) throw new UserError('email', 'INVALIDE');   // obligatoire (direction, 27/11/2026)
  if (msg.length < 10) throw new UserError('message', 'INVALIDE');
  var cache = CacheService.getScriptCache(), cle = 'dms_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMddHH'), n = Number(cache.get(cle) || 0);
  if (n >= 30) throw new UserError('trop', 'TROP');
  cache.put(cle, String(n + 1), 3700);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = camFeuille_(DMS_ONGLET, DMS_ENTETES), der = sh.getLastRow(), deja = false;
    if (der >= 2) sh.getRange(Math.max(2, der - 19), 1, Math.min(20, der - 1), 6).getValues().forEach(function (r) {   // même personne, même ville, à l'instant : double envoi
      var le = r[1] instanceof Date ? Utilities.formatDate(r[1], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[1]);
      if (String(r[3]) === tel && String(r[5]) === ville && le.slice(0, 13) === maintenant_().slice(0, 13)) deja = true;
    });
    var idDs = 'DS-' + Utilities.formatDate(new Date(), TZ, 'yyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 90 + 10);
    if (!deja) sh.appendRow([idDs, maintenant_(), nom, tel, mail, ville, terrain, delai, msg, langue, 'nouvelle', '', '', '']);
  } finally { lock.releaseLock(); }
  if (!deja) siteCourriel_('Site — demande pour ouvrir une station : ' + nom + ' (' + idDs + ')',
    [['Demande', idDs], ['Reçue le', maintenant_()], ['Nom', nom], ['Téléphone', tel], ['Courriel', mail], ['Ville', ville], ['Terrain', terrain], ['Délai', delai], ['Langue du site', SITE_LANGUES[langue]], ['Message', '\n' + msg],
     ['Dans l\'application', 'Tableau de bord › 📝 Demandes']], mail);
  return { recu: true };
}
function demandesListe_() {
  var sh = camFeuille_(DMS_ONGLET, DMS_ENTETES);
  var l = camLignes_(sh, DMS_ENTETES.length).map(function (r, i) {
    var o = { ligne: i + 2 }; DMS_ENTETES.forEach(function (k, j) { o[k] = r[j] instanceof Date ? Utilities.formatDate(r[j], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[j] === null ? '' : r[j]); }); return o;
  }).filter(function (o) { return o.id; }).reverse();
  return { demandes: l, statuts: DMS_STATUTS, nouvelles: l.filter(function (o) { return o.statut === 'nouvelle'; }).length };
}
function demandeStatut_(ctx, p) {
  var st = String(p.statut || ''), note = dmsTexte_(p.note, 300);
  if (DMS_STATUTS.indexOf(st) < 0) throw new UserError('Statut inconnu.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = camFeuille_(DMS_ONGLET, DMS_ENTETES), d = demandesListe_().demandes.filter(function (x) { return x.id === String(p.id || ''); })[0];
    if (!d) throw new UserError('Demande introuvable. Actualisez la page.');
    sh.getRange(d.ligne, 11, 1, 4).setValues([[st, ctx.nom, maintenant_(), note ? (d.note ? d.note + ' ; ' : '') + note : d.note]]);
    journal_(ctx, 'demande-station', d.id + ' → ' + st);
  } finally { lock.releaseLock(); }
  return demandesListe_();
}


/* ============================ À l'honneur : équipe et employé(e) du mois (m1.39, 27/11/2026) ============================
 * Propriétaire, 27/11/2026 : une page du site pour que les employés se sentent appréciés.
 *  - « Équipe du mois » = la 1re station du RRD Challenge du mois (points lus dans l'Activity Log), confirmée par la direction.
 *  - « Employé(e) du mois » = vote des collègues dans l'application (tout le réseau : stations et camions), du 20 à la fin du mois ;
 *    une voix par employé et par mois (la dernière compte) ; pas pour soi-même. La direction confirme.
 *  - Sur le site : prénom + nom de la station ; la photo seulement après le « oui » donné sur le téléphone de la station (ou du camion).
 *  - Rien n'est publié avant la confirmation de la direction ; jamais de montant ni de prix. */
var VOT_ONGLET = 'Votes employé du mois', VOT_ENTETES = ['id', 'recu_le', 'mois', 'votant', 'votant_station', 'pour', 'pour_station', 'appareil', 'cid', 'note'];
var HON_ONGLET = 'À l\'honneur (site)', HON_ENTETES = ['mois', 'genre', 'station', 'station_nom', 'noms', 'pourquoi', 'photo_id', 'accord', 'accord_le', 'accord_appareil', 'confirme_par', 'confirme_le', 'retire'];
var VOT_JOUR_DEBUT = 20;   // le vote ouvre le 20 du mois et ferme le dernier jour à minuit (heure d'Haïti)

function votNorm_(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase(); }
function votOuvert_() { return Number(msgJour_(0).slice(8, 10)) >= VOT_JOUR_DEBUT; }
function horsTest_(code) { return code !== STATION_FORMATION && code !== 'CAM:' + CAM_TEST; }
function votNoms_() {
  var noms = {};
  stations_().forEach(function (s) { if (estVrai_(s.actif)) noms[String(s.code)] = String(s.nom); });
  camions_().forEach(function (c) { if (c.actif) noms['CAM:' + c.code] = c.nom; });
  return noms;
}
/** Les employés des 45 derniers jours, d'après les rapports des stations et des camions (sans doublon), par station / camion. */
function votCandidats_() {
  var lim = msgJour_(-45), noms = votNoms_(), par = {}, vus = {};
  var ajout = function (code, liste) {
    if (!noms[code] || !horsTest_(code)) return;
    (liste || []).forEach(function (n) {
      n = String(n || '').replace(/\s+/g, ' ').trim();
      if (n.length < 2 || n.length > 60) return;
      var k = code + '|' + votNorm_(n); if (vus[k]) return; vus[k] = 1;
      (par[code] = par[code] || []).push(n);
    });
  };
  rapportsEffectifs_().forEach(function (r) { if (!estAnnule(r) && iso(r.date_rapport) >= lim) ajout(String(r.station), decouperNoms(r.employes_service)); });
  camRapports_(1500).forEach(function (r) { if (!r.annule && r.date >= lim) ajout('CAM:' + r.camion, decouperNoms(r.employes)); });
  return Object.keys(par).sort(function (a, b) { return noms[a] < noms[b] ? -1 : 1; })
    .map(function (k) { return { code: k, nom: noms[k], employes: par[k].sort(function (a, b) { return votNorm_(a) < votNorm_(b) ? -1 : 1; }) }; });
}
function votLire_(mois) {
  var sh = camFeuille_(VOT_ONGLET, VOT_ENTETES), n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, VOT_ENTETES.length).getValues().map(function (r) {
    return { id: Number(r[0]) || 0, recu_le: phTexte_(r[1]), mois: String(r[2]).slice(0, 7), votant: String(r[3]), votant_station: String(r[4]), pour: String(r[5]), pour_station: String(r[6]), cid: String(r[8]) };
  }).filter(function (v) { return !mois || v.mois === mois; });
}
/** Les voix qui comptent : la dernière de chaque votant (même nom, même station) pour le mois. */
function votCompte_(mois) {
  var der = {};
  votLire_(mois).forEach(function (v) { der[v.votant_station + '|' + votNorm_(v.votant)] = v; });
  var t = {}, noms = votNoms_();
  Object.keys(der).forEach(function (k) {
    var v = der[k], c = v.pour_station + '|' + votNorm_(v.pour);
    (t[c] = t[c] || { nom: v.pour, station: v.pour_station, station_nom: noms[v.pour_station] || v.pour_station, voix: 0 }).voix++;
  });
  return { votants: Object.keys(der).length, liste: Object.keys(t).map(function (k) { return t[k]; }).sort(function (a, b) { return b.voix - a.voix || (votNorm_(a.nom) < votNorm_(b.nom) ? -1 : 1); }) };
}
function honLire_() {
  var sh = camFeuille_(HON_ONGLET, HON_ENTETES), n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, HON_ENTETES.length).getValues().map(function (r, i) {
    return { ligne: i + 2, mois: String(r[0]).slice(0, 7), genre: String(r[1]), station: String(r[2]), station_nom: String(r[3]), noms: String(r[4]), pourquoi: String(r[5]),
      photo_id: String(r[6] || ''), accord: String(r[7] || ''), accord_le: phTexte_(r[8]), confirme_par: String(r[10] || ''), confirme_le: phTexte_(r[11]), retire: estVrai_(r[12]) };
  });
}
function honCode_(app) {   // le code de la station ou du camion de ce téléphone, ou ''
  if (app.role === 'camion' && app.camion) return 'CAM:' + app.camion.code;
  return (!app.role && app.station) ? String(app.station.code) : '';
}

/** Téléphone d'une station ou d'un camion : le vote du mois et, s'il y en a, la demande d'accord pour la photo sur le site. */
function votesTel_(app) {
  var code = honCode_(app);
  if (!code) throw new UserError('Réservé au téléphone d\'une station ou d\'un camion.', 'FORBIDDEN');
  var mois = msgJour_(0).slice(0, 7), groupes = horsTest_(code) ? votCandidats_() : [], deja = {};
  votLire_(mois).forEach(function (v) { if (v.votant_station === code) deja[votNorm_(v.votant)] = v.pour; });
  var miens = (groupes.filter(function (g) { return g.code === code; })[0] || { employes: [] }).employes;
  var accords = honLire_().filter(function (h) { return !h.retire && h.station === code && h.photo_id && !h.accord; })
    .map(function (h) { return { mois: h.mois, genre: h.genre, noms: h.noms, station_nom: h.station_nom }; });
  return { mois: mois, ouvert: votOuvert_() && horsTest_(code), code: code, miens: miens, groupes: groupes,
    deja: miens.filter(function (n) { return deja[votNorm_(n)]; }).map(function (n) { return { votant: n, pour: deja[votNorm_(n)] }; }), accords: accords };
}
function vote_(app, p) {
  var code = honCode_(app);
  if (!code) throw new UserError('Réservé au téléphone d\'une station ou d\'un camion.', 'FORBIDDEN');
  if (!horsTest_(code)) throw new UserError('Téléphone de test : le vote n\'est pas ouvert.');
  if (!votOuvert_()) throw new UserError('Le vote ouvre le ' + VOT_JOUR_DEBUT + ' du mois.');
  var cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40), groupes = votCandidats_();
  var dans = function (st, nom) { var g = groupes.filter(function (x) { return x.code === st; })[0]; return g ? g.employes.filter(function (n) { return votNorm_(n) === votNorm_(nom); })[0] || '' : ''; };
  var votant = dans(code, p.votant), pourSt = String(p.pour_station || ''), pour = dans(pourSt, p.pour);
  if (!votant) throw new UserError('Choisissez votre nom dans la liste.');
  if (!pour) throw new UserError('Choisissez un(e) collègue dans la liste.');
  if (pourSt === code && votNorm_(pour) === votNorm_(votant)) throw new UserError('On ne vote pas pour soi-même.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var l = votLire_(), mois = msgJour_(0).slice(0, 7);
    if (cid && l.some(function (v) { return v.cid === cid; })) return { recu: true };
    var id = l.reduce(function (m, v) { return Math.max(m, v.id); }, 0) + 1;
    camFeuille_(VOT_ONGLET, VOT_ENTETES).appendRow([id, maintenant_(), mois, votant, code, pour, pourSt, app.id, cid, '']);
  } finally { lock.releaseLock(); }
  return { recu: true };
}
function accordPhoto_(app, p) {
  var code = honCode_(app);
  if (!code) throw new UserError('Réservé au téléphone d\'une station ou d\'un camion.', 'FORBIDDEN');
  var h = honLire_().filter(function (x) { return !x.retire && x.station === code && x.mois === String(p.mois) && x.genre === String(p.genre) && x.photo_id; })[0];
  if (!h) throw new UserError('Cette demande n\'existe plus.');
  if (h.accord) return { accord: h.accord };
  var oui = p.oui === true, sh = camFeuille_(HON_ONGLET, HON_ENTETES);
  if (oui) { try { DriveApp.getFileById(h.photo_id).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { throw new UserError('Photo introuvable. Prévenez la direction.'); } }
  sh.getRange(h.ligne, 8, 1, 3).setValues([[oui ? 'oui' : 'non', maintenant_(), app.id]]);
  try { CacheService.getScriptCache().remove('honneur_public'); } catch (e) { }
  return { accord: oui ? 'oui' : 'non' };
}

/** Bureau : points du RRD Challenge du mois (Activity Log), voix, et ce qui est déjà confirmé. */
function honChallenge_(mois) {
  if (!liensRrd_()) return [];   // m1.58 : points du Challenge dans l'Activity Log de RRD
  var log = SpreadsheetApp.openById(DSR_ACTIVITY_LOG_ID), sh = log.getSheetByName('RRD Challenge (points)'), tz = log.getSpreadsheetTimeZone(), t = {};
  if (!sh || sh.getLastRow() < 2) return [];
  var noms = votNoms_();
  sh.getRange(2, 1, sh.getLastRow() - 1, 13).getValues().forEach(function (r) {
    var d = r[0] instanceof Date ? Utilities.formatDate(r[0], tz, 'yyyy-MM-dd') : String(r[0] || '').slice(0, 10), code = stkCode_(r[1]);
    if (d.slice(0, 7) !== mois || !code || !noms[code] || !horsTest_(code)) return;
    var x = t[code] = t[code] || { code: code, nom: noms[code], points: 0, jours: 0 };
    x.points += Number(r[12]) || 0; x.jours++;
  });
  return Object.keys(t).map(function (k) { return t[k]; }).sort(function (a, b) { return b.points - a.points || (a.nom < b.nom ? -1 : 1); });
}
function honneurBureau_(p) {
  var mois = /^\d{4}-\d{2}$/.test(String(p.mois || '')) ? String(p.mois) : msgJour_(0).slice(0, 7), ch = [];
  var err = '';
  try { ch = honChallenge_(mois); } catch (e) { err = 'Classement du RRD Challenge illisible : ' + (e.message || e); }
  var c = votCompte_(mois), noms = votNoms_(), equipes = {};
  rapportsEffectifs_().forEach(function (r) {   // les noms de l'équipe pendant le mois, pour préremplir « Équipe du mois »
    if (estAnnule(r) || iso(r.date_rapport).slice(0, 7) !== mois) return;
    var code = String(r.station), e = equipes[code] = equipes[code] || [];
    decouperNoms(r.employes_service).forEach(function (n) { n = String(n).trim(); if (n && !e.some(function (x) { return votNorm_(x) === votNorm_(n); })) e.push(n); });
  });
  return { mois: mois, aujourdhui: msgJour_(0), ouvert: votOuvert_(), debut: VOT_JOUR_DEBUT, challenge: ch, challenge_erreur: err, votes: c.liste, votants: c.votants,
    equipes: equipes, stations: Object.keys(noms).filter(horsTest_).map(function (k) { return { code: k, nom: noms[k] }; }),
    honneur: honLire_().filter(function (h) { return h.mois === mois; }).map(function (h) { return { genre: h.genre, station: h.station, station_nom: h.station_nom, noms: h.noms, pourquoi: h.pourquoi, photo: !!h.photo_id, accord: h.accord, confirme_par: h.confirme_par, confirme_le: h.confirme_le, retire: h.retire }; }) };
}
function honneurConfirmer_(ctx, p) {
  var mois = String(p.mois || ''), genre = p.genre === 'equipe' ? 'equipe' : p.genre === 'employe' ? 'employe' : '';
  if (!/^\d{4}-\d{2}$/.test(mois) || !genre) throw new UserError('Mois ou genre manquant.');
  var noms = votNoms_(), station = String(p.station || '');
  if (!noms[station] || !horsTest_(station)) throw new UserError('Choisissez la station.');
  var liste = String(p.noms || '').replace(/[\r\n]+/g, ', ').replace(/\s+/g, ' ').trim().slice(0, 300);
  var pourquoi = String(p.pourquoi || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!liste) throw new UserError(genre === 'equipe' ? 'Écrivez les prénoms de l\'équipe.' : 'Choisissez l\'employé(e).');
  if (/^[=+\-@]/.test(liste)) liste = ' ' + liste;
  if (/^[=+\-@]/.test(pourquoi)) pourquoi = ' ' + pourquoi;
  var photoId = '';
  if (p.photo) {
    var m = /^data:image\/(jpeg|png);base64,(.+)$/.exec(String(p.photo));
    if (!m) throw new UserError('Photo illisible.');
    var dossier = phDossier_({ code: 'HON', nom: 'À l\'honneur' }, mois + '-01', 'HON', 'RRD – À l\'honneur (photos du site)');
    photoId = dossier.createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], mois + '_' + genre + '_' + station + '.' + (m[1] === 'png' ? 'png' : 'jpg'))).getId();
  }
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = camFeuille_(HON_ONGLET, HON_ENTETES), ex = honLire_().filter(function (h) { return h.mois === mois && h.genre === genre && !h.retire; })[0];
    var ligne = [mois, genre, station, noms[station], liste, pourquoi, photoId, '', '', '', ctx.nom, maintenant_(), ''];
    if (ex) {
      if (!photoId && ex.station === station) { ligne[6] = ex.photo_id; ligne[7] = ex.accord; ligne[8] = ex.accord_le; }   // même station, pas de nouvelle photo : l'accord donné reste
      sh.getRange(ex.ligne, 1, 1, HON_ENTETES.length).setValues([ligne]);
    } else sh.appendRow(ligne);
    journal_(ctx, 'honneur', mois + ' ' + genre + ' ' + station);
  } finally { lock.releaseLock(); }
  try { CacheService.getScriptCache().remove('honneur_public'); } catch (e) { }
  return honneurBureau_({ mois: mois });
}
function honneurRetirer_(ctx, p) {
  var h = honLire_().filter(function (x) { return x.mois === String(p.mois) && x.genre === String(p.genre) && !x.retire; })[0];
  if (!h) throw new UserError('Rien à retirer.');
  camFeuille_(HON_ONGLET, HON_ENTETES).getRange(h.ligne, 13).setValue('oui');
  if (h.photo_id) { try { DriveApp.getFileById(h.photo_id).setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) { } }
  journal_(ctx, 'honneur-', h.mois + ' ' + h.genre);
  try { CacheService.getScriptCache().remove('honneur_public'); } catch (e) { }
  return honneurBureau_({ mois: h.mois });
}
/** Public (site redrebel.us) : la dernière équipe et le (la) dernier(ère) employé(e) du mois confirmés. Prénoms seulement. */
function honneurPublic_() {
  var cache = CacheService.getScriptCache(), c = cache.get('honneur_public');
  if (c) return JSON.parse(c);
  var prenom = function (n) { return String(n).trim().split(/\s+/)[0] || ''; };
  var garde = {};
  honLire_().filter(function (h) { return !h.retire; }).forEach(function (h) { if (!garde[h.genre] || h.mois >= garde[h.genre].mois) garde[h.genre] = h; });
  var o = { liste: ['equipe', 'employe'].filter(function (g) { return garde[g]; }).map(function (g) {
    var h = garde[g];
    return { genre: g, mois: h.mois, station: h.station_nom, prenoms: h.noms.split(/\s*,\s*/).map(prenom).filter(String), pourquoi: h.pourquoi.trim(),
      photo: h.photo_id && h.accord === 'oui' ? 'https://drive.google.com/thumbnail?id=' + h.photo_id + '&sz=w800' : '' };
  }) };
  try { cache.put('honneur_public', JSON.stringify(o), 600); } catch (e) { }
  return o;
}


/* ============================ Ventes (pilote) ============================
 * Une ligne par vente notée sur le téléphone : gallons et paiement (cash ou crédit + client). Aucun prix ni montant ici :
 * le bureau garde son prix, rien n'est inventé. « erreur » = la station signale qu'une vente déjà envoyée est fausse ;
 * la vente d'origine reste telle quelle et seul le bureau corrige. Renvoyer la même vente (même cid) ne crée jamais de doublon. */
/* m1.43 (propriétaire 28/11/2026) : à l'écran et dans les messages, toujours « HTD », jamais « dollars haïtiens » en toutes lettres.
 * La valeur gardée dans les feuilles (CURRENCY) ne change pas : les anciennes lignes et les soldes des camions s'y comparent. */
function devA_(x) { x = String(x === undefined || x === null ? '' : x); return /^dollars? ha[iï]tiens?$/i.test(x.trim()) ? 'HTD' : x; }
function resCode_(v) {   // « RRD:T:000123 », « T-000123 », « 123 » → « T-000123 » ; autre chose → ''
  var t = String(v || '').toUpperCase().replace(/\s+/g, ''), m = t.match(/^RRD:T:(\d{1,8})$/) || t.match(/^T-?(\d{1,8})$/) || t.match(/^(\d{1,8})$/);
  return m && Number(m[1]) > 0 ? 'T-' + ('000000' + Number(m[1])).slice(-6) : '';
}
function resTel_(v) { var d = String(v || '').replace(/\D/g, ''); if (d.length === 8) d = '509' + d; return d.length >= 10 && d.length <= 15 ? d : ''; }
function resListe_() {
  var sh = camFeuille_(RES_ONGLET, RES_ENTETES);
  return camLignes_(sh, RES_ENTETES.length).map(function (r, i) { return { ligne: i + 2, reservoir: String(r[0] || '').trim(), tel: String(r[1] || '').replace(/\D/g, ''), nom: String(r[2] || '').trim(),
    station: String(r[3] || '').trim().toUpperCase(), premier_le: r[4], ventes: Number(r[6]) || 0 }; })
    .filter(function (r) { return r.reservoir; });
}
/** m1.45 : les réservoirs vus par une station. La station de test TST ne voit que ses propres essais depuis la dernière saisie du code ;
 * les vraies stations ne voient jamais les essais de TST. */
function resVue_(code) {
  code = String(code || '').toUpperCase();
  return resListe_().filter(function (r) {
    if (code === STATION_FORMATION) return r.station === STATION_FORMATION && !tstAvant_(STATION_FORMATION, r.premier_le);
    return r.station !== STATION_FORMATION;
  });
}
/* Appelé sous verrou par venteMobile_. Rend une note pour la vente ('' si rien à signaler). */
function resNoter_(res, tel, nom, st, date, app) {
  var sh = camFeuille_(RES_ONGLET, RES_ENTETES); camEntetes_(sh, RES_ENTETES);
  var sur = function (t) { return /^[=+\-@]/.test(t) ? ' ' + t : t; };
  var x = resVue_(st.code).filter(function (r) { return r.reservoir === res; })[0];
  if (!x) {
    if (!tel) return 'réservoir ' + res + ' scanné sans téléphone du client : pas enregistré';
    sh.appendRow([res, "'" + tel, sur(nom), st.code, maintenant_(), date, 1, 'scan à la vente, appareil ' + app.id + (st.code === STATION_FORMATION ? ' (formation)' : ''), '']);
    return '';
  }
  sh.getRange(x.ligne, 6, 1, 2).setValues([[date, x.ventes + 1]]);
  if (tel && x.tel && tel !== x.tel) return 'réservoir ' + res + ' déjà lié au ' + x.tel + ' (téléphone donné : ' + tel + ') : à vérifier par le bureau';
  return '';
}
function venteMobile_(app, p) {
  if (app.role || !app.station) throw new UserError('Réservé au téléphone d\'une station.', 'FORBIDDEN');
  var st = app.station;
  if (!aFonction_(app, 'vente')) throw new UserError('La caisse (vente) n\'est pas ouverte pour ce téléphone. Demandez à la direction.', 'FORBIDDEN');
  var genre = String(p.genre || '');
  if (genre !== 'vente' && genre !== 'erreur') throw new UserError('Opération inconnue.');
  var cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) throw new UserError('Vente sans identifiant.');
  var recu = new Date(), pris = new Date(Number(p.pris_ms) || 0), note = '';
  if (!(pris.getTime() > 0) || pris.getTime() > recu.getTime() + 10 * 60000) { note = 'Heure du téléphone refusée : heure de réception utilisée'; pris = recu; }
  else if (recu.getTime() - pris.getTime() > 31 * 864e5) throw new UserError('Vente trop ancienne (plus de 31 jours).');
  // journée de la vente : comme sur le téléphone, avant 4 h du matin c'est encore la veille
  var jour = Number(Utilities.formatDate(pris, TZ, 'H')) < 4 ? new Date(pris.getTime() - 864e5) : pris;
  var date = Utilities.formatDate(jour, TZ, 'yyyy-MM-dd'), heure = Utilities.formatDate(pris, TZ, 'HH:mm');
  var l = { gallons: '', paiement: '', client: '', parent: '', motif: '', prix: '', montant: '', prix_tel: '', res: '', tel: '', nom: '' };
  if (genre === 'vente') {
    var g = Number(phNombre_(String(p.gallons === undefined || p.gallons === null ? '' : p.gallons)));
    if (!(g > 0)) throw new UserError('Nombre de gallons illisible.');
    if (g > 500) throw new UserError('Plus de 500 gallons pour une seule vente : vérifiez le chiffre.');
    l.gallons = Math.round(g * 100) / 100;
    l.paiement = String(p.paiement || '');
    if (l.paiement !== 'cash' && l.paiement !== 'credit') throw new UserError('Dites si la vente est cash ou à crédit.');
    l.client = String(p.client || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (l.paiement === 'credit' && !l.client) throw new UserError('Écrivez le nom du client pour une vente à crédit.');
    if (l.paiement === 'cash') l.client = '';
    var pv = prixPour(lire_(SHEETS.PRIX), String(st.code), date);   // le prix du bureau pour le jour de la vente ; jamais celui du téléphone
    l.prix = pv && pv.prix > 0 ? pv.prix : '';
    l.montant = l.prix !== '' ? Math.round(l.gallons * l.prix * 100) / 100 : '';
    l.prix_tel = Number(p.prix_vu) > 0 ? Number(p.prix_vu) : '';
    if (l.prix === '') note = (note ? note + ' ; ' : '') + 'prix du bureau manquant : montant à calculer par le bureau';
    else if (l.prix_tel !== '' && l.prix_tel !== l.prix) note = (note ? note + ' ; ' : '') + 'prix montré sur le téléphone ' + l.prix_tel + ', prix du bureau ' + l.prix + ' gardé';
    if (Number(p.forfait) > 0) {   // m1.46 : forfait (ex. 1,3 gal pour 100 HTD) : le montant du forfait, pas gallons × prix
      var fo = VENTE_FORFAITS.filter(function (f) { return f.gallons === l.gallons && f.montant === Number(p.forfait); })[0];
      if (fo) { l.prix = ''; l.montant = fo.montant; note = (note ? note + ' ; ' : '') + 'forfait ' + fo.gallons + ' gal = ' + fo.montant + ' HTD'; }
      else note = (note ? note + ' ; ' : '') + 'forfait inconnu (' + l.gallons + ' gal pour ' + Number(p.forfait) + ') : prix du bureau gardé';
    }
    if (String(p.reservoir || '').trim()) {   // m1.42 : réservoir scanné (facultatif)
      l.res = resCode_(p.reservoir);
      if (!l.res) note = (note ? note + ' ; ' : '') + 'code de réservoir illisible : ' + String(p.reservoir).slice(0, 30);
      l.tel = resTel_(p.client_tel);
      l.nom = String(p.client_nom || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    }
  } else {
    l.parent = String(p.parent || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
    l.motif = String(p.motif || '').trim().slice(0, 200);
    if (!l.parent || !l.motif) throw new UserError('Dites quelle vente est fausse et pourquoi.');
  }
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var sh = camFeuille_(VENTE_ONGLET, VENTE_ENTETES); camEntetes_(sh, VENTE_ENTETES);
    var n = sh.getLastRow();
    if (n > 1) {
      var from = Math.max(2, n - 4999), cids = sh.getRange(from, 1, n - from + 1, 1).getValues();
      for (var i = 0; i < cids.length; i++) if (String(cids[i][0]) === cid) return { recu: true, deja: true, cid: cid };
    }
    var sur = function (t) { return /^[=+\-@]/.test(t) ? ' ' + t : t; };   // jamais une formule dans la feuille
    var recuNo = String(p.recu_no || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    if (l.res) { var nr = resNoter_(l.res, l.tel, l.nom || l.client, st, date, app); if (nr) note = (note ? note + ' ; ' : '') + nr; }
    sh.appendRow([cid, st.code, date, heure, l.gallons, l.paiement, sur(l.client), genre, l.parent, sur(l.motif), app.id, maintenant_(), note, l.prix, l.montant, l.prix_tel, recuNo, l.res, l.tel ? "'" + l.tel : '']);
    return { recu: true, cid: cid, date: date, prix: l.prix, montant: l.montant };
  } finally { lock.releaseLock(); }
}

/** Bureau (m1.41) : ventes du pilote par station et par jour (chaque vente avec prix et montant), comparées aux gallons du compteur
 * des rapports, et le crédit par client. Une vente sans prix du bureau n'a pas de montant : elle est comptée à part, jamais estimée. */
function ventesBureau_(p) {
  var auj = dateRapport(), du = /^\d{4}-\d{2}-\d{2}$/.test(String(p.du || '')) ? String(p.du) : auj, au = /^\d{4}-\d{2}-\d{2}$/.test(String(p.au || '')) ? String(p.au) : du;
  if (au < du) throw new UserError('Dates inversées.');
  var noms = {}; stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); });
  var sh = camFeuille_(VENTE_ONGLET, VENTE_ENTETES), n = sh.getLastRow(), lignes = [];
  if (n > 1) {
    var h = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), VENTE_ENTETES.length)).getValues()[0].map(String);
    lignes = sh.getRange(2, 1, n - 1, h.length).getValues().map(function (r) { var o = {}; h.forEach(function (k, j) { if (k) o[k] = r[j]; }); return o; });
  }
  var jourDe = function (v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || '').slice(0, 10); };
  var erreurs = {}; lignes.forEach(function (r) { if (String(r.genre) === 'erreur') (erreurs[String(r.vente_signalee)] = erreurs[String(r.vente_signalee)] || []).push(String(r.motif || '').trim()); });
  var st = String(p.station || ''), groupes = {}, credit = {};
  lignes.forEach(function (r) {
    var d = jourDe(r.date); if (String(r.genre) !== 'vente' || d < du || d > au || (st && String(r.station) !== st)) return;
    var k = String(r.station) + '|' + d;
    var g = groupes[k] = groupes[k] || { station: String(r.station), station_nom: noms[String(r.station)] || String(r.station), date: d, ventes: [], gallons: 0, montant: 0, cash: 0, credit: 0, sans_prix: 0, signalees: 0 };
    var gal = Number(r.gallons) || 0, mt = r.montant === '' || r.montant === null ? null : Number(r.montant), heure = r.heure instanceof Date ? Utilities.formatDate(r.heure, TZ, 'HH:mm') : String(r.heure || '');
    var e = erreurs[String(r.cid)] || [];
    g.ventes.push({ cid: String(r.cid), recu_no: String(r.recu_no || ''), heure: heure, gallons: gal, prix: r.prix_gal === '' ? null : Number(r.prix_gal), montant: mt, paiement: String(r.paiement), client: String(r.client || '').trim(), erreur: e.join(' ; '), note: String(r.note || ''), reservoir: String(r.reservoir || ''), client_tel: String(r.client_tel || '').replace(/\D/g, '') });
    g.gallons += gal; if (mt === null) g.sans_prix++; else { g.montant += mt; if (String(r.paiement) === 'credit') g.credit += mt; else g.cash += mt; }
    if (e.length) g.signalees++;
    if (String(r.paiement) === 'credit') { var c = String(r.client || '').trim() || '(sans nom)', ck = String(r.station) + '|' + votNorm_(c);
      var x = credit[ck] = credit[ck] || { client: c, station_nom: noms[String(r.station)] || String(r.station), nb: 0, gallons: 0, montant: 0, sans_prix: 0, dernier: '' };
      x.nb++; x.gallons += gal; if (mt === null) x.sans_prix++; else x.montant += mt; if (d > x.dernier) x.dernier = d; }
  });
  var compteur = {};   // gallons du compteur (rapports valides) par station et jour
  rapportsEffectifs_().forEach(function (r) {
    if (estAnnule(r)) return; var d = iso(r.date_rapport), k = String(r.station) + '|' + d; if (!groupes[k]) return;
    compteur[k] = (compteur[k] || 0) + (num(r.closing_meter) - num(r.opening_meter));
  });
  var ar = function (v) { return Math.round(v * 100) / 100; };
  var jours = Object.keys(groupes).sort().reverse().map(function (k) {
    var g = groupes[k]; g.gallons = ar(g.gallons); g.montant = ar(g.montant); g.cash = ar(g.cash); g.credit = ar(g.credit);
    g.compteur = compteur[k] === undefined ? null : ar(compteur[k]);
    g.ventes.sort(function (a, b) { return a.heure < b.heure ? -1 : 1; });
    return g;
  });
  return { du: du, au: au, aujourdhui: auj, station: st, devise: CURRENCY, stations: stationsVente_().map(function (c) { return { code: c, nom: noms[c] || c }; }), jours: jours,
    credit: Object.keys(credit).map(function (k) { var x = credit[k]; x.gallons = ar(x.gallons); x.montant = ar(x.montant); return x; }).sort(function (a, b) { return b.montant - a.montant; }) };
}

/* ============================ m1.47 (propriétaire, 28/11/2026) ============================
 * 1. Dépôts : chaque dépôt écrit dans un rapport de fermeture est rapproché d'un bordereau (5 gourdes = 1 HTD).
 * 2. Rappels automatiques en créole aux stations (textes approuvés par le propriétaire le 28/11/2026, mot pour mot) :
 *    - 8 h 45, jour de banque : trop de cash dans la caisse (dernier rapport au-dessus du seuil) → rappel de dépôt ;
 *    - 18 h 45 : rapport de fermeture envoyé trop tôt (10 min ou plus avant l'heure de fermeture) → rappel des heures.
 *    Au plus 3 messages de routine par station et par jour (le rappel de dépôt est P1, il ne compte pas).
 *    Courriel P1 à la direction quand un dépôt n'est pas confirmé. Jamais de montant dans un message aux stations.
 * 3. Transferts de propane d'un camion à un autre : le camion qui donne l'écrit (gallons, photo, GPS), celui qui reçoit confirme ;
 *    le bureau peut confirmer à la place. Un écart entre les deux chiffres est une alerte.
 * 4. Alertes : une page du tableau de bord réunit ce que les courriels du soir disaient, pour la direction.
 * 5. Site redrebel.us : demande de livraison en vrac, offres d'emploi et candidatures (avec CV).
 * 6. RH : postes, candidatures, employés, dossier de chaque employé (embauche, affectation, congés, formation, avertissements, sortie).
 */
var ACTIVITE_ID = '1m__plbPUBIIQ0DTUE55-Ks0vx68mNH3i2-UZDZNBEv4';   // classeur « Activity Log » (Envoi bordereaux, Digest du soir)
var DEP_SEUIL = 10000, DEP_SEUILS = { M83: 20000 };                // en HTD : 50 000 HTG (Mahotière 83 : 100 000 HTG), règle d'avant
var DEP_FERIES = ['2026-01-01', '2026-01-02', '2026-02-17', '2026-04-03', '2026-05-01', '2026-05-18', '2026-08-15', '2026-10-17', '2026-11-01', '2026-11-02', '2026-11-18', '2026-12-25',
  '2027-01-01', '2027-01-02', '2027-02-09', '2027-03-26', '2027-05-01', '2027-05-18', '2027-05-27', '2027-08-14', '2027-08-15', '2027-09-20'];
var DEP_APRESMIDI = ['2026-02-16', '2026-12-24', '2026-12-31', '2027-02-08'];   // banque fermée l'après-midi : compté comme fermé
var TXT_DEPOT = 'Bonjou! Nou gen twòp kach nan mikwosant lan. Pa bliye fè depo avan labank fèmen aprè midi a. Mèsi! ';
var TXT_DEPOT_VEILLE = 'Bonjou! Nou gen twòp kòb kach nan mikwosant lan. Al fè depo jodi a avan labank fèmen, paske l ap fèmen demen. Mèsi !';
var TXT_TOT = 'Bonswa. Nou remake rapò jounen an pa rive nan lè li dwe rive a, n ap raple nou ke biznis lan ouvri a 6è nan matin e li femen a 5:30 nan aswè. Tanpri respekte lè sa yo chak jou, li enpòtan pou nou tout. Mèsi pou bon konprann nou.';
var AUTO_PAR = 'Automatique';
var DIR_COURRIELS = ['redrebeldistribution@gmail.com', 'estima.elisana@gmail.com'];

function n147_(v) { var x = Number(String(v === null || v === undefined ? '' : v).replace(/[\s  ,]/g, '')); return isFinite(x) ? x : 0; }
function jFr_(d) { return String(d || '').split('-').reverse().join('/'); }
function banqueOuverte_(d) {
  var j = new Date(d + 'T12:00:00Z').getUTCDay();
  return j !== 0 && DEP_FERIES.indexOf(d) < 0 && DEP_APRESMIDI.indexOf(d) < 0;
}
function stationsSuivies_() { return stations_().filter(function (s) { return estVrai_(s.actif) && String(s.code) !== STATION_FORMATION; }); }
function heureSoumis_(v) {   // « 2026-11-28 5:56:54 » ou une date → « 05:56 »
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'HH:mm');
  var m = String(v || '').match(/(\d{1,2}):(\d{2})/); return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
}
function jourSoumis_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || '').slice(0, 10); }

/* ---------------- 1. Dépôts et bordereaux ---------------- */
function envoiBordereauxTelegram_() {   // bordereaux d'avant l'application (onglet « Envoi bordereaux »), en gourdes, sans station
  if (!liensRrd_()) return [];   // m1.58
  try {
    var sh = SpreadsheetApp.openById(ACTIVITE_ID).getSheetByName('Envoi bordereaux');
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, 12).getValues().map(function (r, i) {
      return { ligne: i + 2, fournisseur: String(r[1] || ''), date: phJour_(r[2]), montant: n147_(r[3]), devise: String(r[4] || 'HTG'), numero: String(r[7] || ''), source: String(r[11] || '') };
    }).filter(function (b) { return b.montant > 0 && b.date && !/\(app\)|application/i.test(b.source); });
  } catch (e) { console.error(e); return []; }
}
/** Rapproche les dépôts des rapports et les bordereaux. Résultat par dépôt : ok, manque (aucun bordereau), ecart (montant différent), usd (à vérifier). */
function depControle_(jours, sansTelegram) {
  var auj = msgJour_(0), du = msgJour_(-(jours || 21)), noms = {};
  stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); });
  var raps = rapportsEffectifs_().filter(function (r) { var c = String(r.station); return !estAnnule(r) && c !== STATION_FORMATION && iso(r.date_rapport) >= du && n147_(r.bank_deposit) > 0; })
    .map(function (r) { return { ref: String(r.ref), station: String(r.station), date: iso(r.date_rapport), periode: String(r.periode || ''), depot: n147_(r.bank_deposit), employe: String(r.employe || '') }; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  var bds = bdLire_(5000).filter(function (b) { return b.station !== STATION_FORMATION && b.date_depot >= sugPlus_(du, -3); })
    .map(function (b) { return { cle: 'A' + b.cid, station: b.station, date: b.date_depot, montant: b.montant, devise: b.devise, beneficiaire: b.beneficiaire, numero: b.numero, fichier: b.fichier_id, pris: false }; });
  var tg = (sansTelegram ? [] : envoiBordereauxTelegram_()).filter(function (b) { return b.date >= sugPlus_(du, -3); })
    .map(function (b) { return { cle: 'T' + b.ligne, station: '', date: b.date, montant: b.montant, devise: b.devise, beneficiaire: b.fournisseur, numero: b.numero, fichier: '', pris: false }; });
  var enHtd = function (b) { return b.devise === 'HTG' ? Math.round(b.montant / 5 * 100) / 100 : b.devise === 'HTD' ? b.montant : null; };
  var dansFenetre = function (b, d) { return b.date >= sugPlus_(d, -1) && b.date <= sugPlus_(d, 3); };
  var out = raps.map(function (r) {
    var x = { ref: r.ref, station: r.station, nom: noms[r.station] || r.station, date: r.date, periode: r.periode, depot: r.depot, employe: r.employe, statut: 'manque', bordereaux: [], ecart: '' };
    var siens = bds.filter(function (b) { return !b.pris && b.station === r.station && dansFenetre(b, r.date); });
    var un = siens.filter(function (b) { return enHtd(b) !== null && Math.abs(enHtd(b) - r.depot) < 1; })[0]
      || tg.filter(function (b) { return !b.pris && dansFenetre(b, r.date) && enHtd(b) !== null && Math.abs(enHtd(b) - r.depot) < 1; })[0];
    if (un) { un.pris = true; x.statut = 'ok'; x.bordereaux = [un]; return x; }
    var memeJour = siens.filter(function (b) { return enHtd(b) !== null; }), somme = memeJour.reduce(function (s, b) { return s + enHtd(b); }, 0);
    if (memeJour.length > 1 && Math.abs(somme - r.depot) < 1) { memeJour.forEach(function (b) { b.pris = true; }); x.statut = 'ok'; x.bordereaux = memeJour; return x; }
    var usd = siens.filter(function (b) { return b.devise === 'USD'; });
    if (usd.length) { usd.forEach(function (b) { b.pris = true; }); x.statut = 'usd'; x.bordereaux = usd; return x; }
    if (siens.length) { siens.forEach(function (b) { b.pris = true; }); x.statut = 'ecart'; x.bordereaux = siens; x.ecart = Math.round((somme - r.depot) * 100) / 100; return x; }
    return x;
  });
  var seuls = bds.filter(function (b) { return !b.pris && b.date >= du; }).map(function (b) { return { station: b.station, nom: noms[b.station] || b.station, date: b.date, montant: b.montant, devise: b.devise, beneficiaire: b.beneficiaire, numero: b.numero, fichier: b.fichier }; });
  out.forEach(function (x) { x.bordereaux = x.bordereaux.map(function (b) { return { date: b.date, montant: b.montant, devise: b.devise, beneficiaire: b.beneficiaire, numero: b.numero, fichier: b.fichier, telegram: b.cle.charAt(0) === 'T' }; }); x.jours = sugJours_(x.date, auj); });
  return { du: du, au: auj, devise: CURRENCY, depots: out.reverse(), bordereaux_seuls: seuls };
}
/** Pour le téléphone d'une station : dépôts de ses rapports qui attendent encore la photo du bordereau (sans montant, 10 derniers jours). */
function depManquantsStation_(code) {
  try {
    return depControle_(10, true).depots.filter(function (d) { return d.station === code && d.statut === 'manque' && d.date >= '2026-11-25' && d.date < msgJour_(0); })
      .map(function (d) { return { date: d.date, periode: d.periode }; });
  } catch (e) { console.error(e); return []; }
}

/* ---------------- 2. Rappels automatiques (déclencheur toutes les 15 min) ---------------- */
function installerRappels147() {
  if (!reseau_().rappels) return 'Pas de rappels automatiques pour ce réseau (textes créoles pas encore approuvés).';   // m1.58
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'rappelsAuto') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('rappelsAuto').timeBased().everyMinutes(15).create();
  return 'Déclencheur « rappelsAuto » installé (toutes les 15 minutes) : rappel de dépôt à 8 h 45, rappel des heures à 18 h 45, courriel P1 si un dépôt n\'est pas confirmé.';
}
/* ---------------- m1.70 : PAUSE (crise de sécurité, propriétaire 05/12/2026) ----------------
 * « Arrêter tous les rappels et le suivi inutile jusqu'à la réouverture des stations » (crise depuis le 02/12/2026).
 * Onglet « Pauses » de la feuille privée : du | au | motif | par | mis_le | leve_par | leve_le. Une ligne sans « au » = pause en cours ;
 * « au » = dernier jour en pause. Les tâches de Claude (RRD Challenge, manquements, objectifs, prime) lisent cet onglet : jours en pause = jours non comptés.
 * Pendant la pause : pas de rappels automatiques aux stations, pas de rappels de photos ni de rapport sur les téléphones, pas d'objectif du jour,
 * pas d'alerte de rapport manquant, de photos ou de rapport de camion. L'argent (dépôts, bordereaux, argent à confirmer) reste suivi.
 * La direction met ou lève la pause dans le tableau de bord, onglet « 🚨 Alertes ». */
var PAUSE_ONGLET = 'Pauses', PAUSE_ENTETES = ['du', 'au', 'motif', 'par', 'mis_le', 'leve_par', 'leve_le'], PAUSE_CACHE_ = null;
function pauseJour_(x) { return x instanceof Date ? Utilities.formatDate(x, TZ, 'yyyy-MM-dd') : String(x == null ? '' : x).trim().slice(0, 10); }
function pauseLire_() {
  if (PAUSE_CACHE_) return PAUSE_CACHE_;
  var sh = ss_().getSheetByName(PAUSE_ONGLET);
  if (!sh || sh.getLastRow() < 2) return (PAUSE_CACHE_ = []);
  var v = sh.getRange(1, 1, sh.getLastRow(), Math.max(PAUSE_ENTETES.length, sh.getLastColumn())).getValues(), h = v[0].map(function (x) { return String(x).trim(); });
  PAUSE_CACHE_ = v.slice(1).map(function (r, i) {
    var o = { _ligne: i + 2 }; h.forEach(function (k, c) { if (k) o[k] = r[c]; });
    o.du = pauseJour_(o.du); o.au = pauseJour_(o.au); o.motif = String(o.motif || '').trim(); return o;
  }).filter(function (p) { return /^\d{4}-\d{2}-\d{2}$/.test(p.du) && (!p.au || /^\d{4}-\d{2}-\d{2}$/.test(p.au)); });
  return PAUSE_CACHE_;
}
function pauseActive_() { var auj = msgJour_(0); return pauseLire_().filter(function (p) { return !p.au && p.du <= auj; })[0] || null; }
function enPause_(d) { return pauseLire_().some(function (p) { return d >= p.du && (!p.au || d <= p.au); }); }
function pausePourTel_() { var p = pauseActive_(); return p ? { du: p.du, motif: p.motif } : null; }
function pauseBureau_() {
  return { pause: pausePourTel_(), pauses: pauseLire_().map(function (p) { return { du: p.du, au: p.au, motif: p.motif, par: String(p.par || ''), leve_par: String(p.leve_par || '') }; }) };
}
function pauseRegler_(ctx, p) {
  var auj = msgJour_(0), dateOk = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')); };
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    PAUSE_CACHE_ = null;
    var act = pauseActive_(), sh = camFeuille_(PAUSE_ONGLET, PAUSE_ENTETES);
    if (p.etat === 'on') {
      if (act) throw new UserError('Une pause est déjà en cours depuis le ' + jFr_(act.du) + '.');
      var du = dateOk(p.du) ? String(p.du) : auj;
      if (du > auj) throw new UserError('Le premier jour de la pause ne peut pas être dans le futur.');
      var motif = String(p.motif || '').trim().slice(0, 200) || 'Pause';
      sh.appendRow([du, '', motif, ctx.nom || ctx.id || '', maintenant_(), '', '']);
      journal_(ctx, 'pause-on', du + ' – ' + motif);
    } else if (p.etat === 'off') {
      if (!act) throw new UserError('Aucune pause en cours.');
      var au = dateOk(p.au) ? String(p.au) : msgJour_(-1);
      if (au > auj) throw new UserError('Le dernier jour de la pause ne peut pas être dans le futur.');
      if (au < act.du) throw new UserError('Le dernier jour de la pause ne peut pas être avant son premier jour (' + jFr_(act.du) + ').');
      var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (x) { return String(x).trim(); });
      var mettre = function (k, val) { var c = h.indexOf(k); if (c >= 0) sh.getRange(act._ligne, c + 1).setValue(val); };
      mettre('au', au); mettre('leve_par', ctx.nom || ctx.id || ''); mettre('leve_le', maintenant_());
      journal_(ctx, 'pause-off', act.du + ' → ' + au);
    } else throw new UserError('Demande inconnue.');
  } finally { lock.releaseLock(); }
  PAUSE_CACHE_ = null;
  return pauseBureau_();
}

function rappelsAuto() {
  var props = PropertiesService.getScriptProperties(), auj = msgJour_(0), hm = Utilities.formatDate(new Date(), TZ, 'HH:mm');
  if (props.getProperty('RAPPELS_ARRET') === 'oui' || !reseau_().rappels) return;   // m1.58
  if (pauseActive_()) return;   // m1.70 : pause en cours (crise) : aucun rappel de dépôt ni d'heures, pas de courriel P1 des dépôts
  if (hm >= '08:45' && hm < '12:00' && props.getProperty('RAPPEL_MATIN') !== auj) { props.setProperty('RAPPEL_MATIN', auj); try { rappelsMatin_(auj); } catch (e) { console.error(e && e.stack || e); } }
  if (hm >= '18:45' && hm < '23:00' && props.getProperty('RAPPEL_SOIR') !== auj) { props.setProperty('RAPPEL_SOIR', auj); try { rappelsSoir_(auj); } catch (e) { console.error(e && e.stack || e); } }
}
function msgAuto_(code, texte, routine) {   // un message automatique pour une station, une seule fois par jour pour le même texte
  var auj = msgJour_(0), l = msgLire_().filter(function (m) { return m.actif && m.date === auj && (m.cible === code || m.cible === 'TOUS'); });
  if (l.some(function (m) { return m.cible === code && m.texte === texte.trim(); })) return false;
  if (routine && l.filter(function (m) { return m.type === 'conseil' || m.par === AUTO_PAR; }).length >= 3) return false;   // plafond : 3 messages de routine par jour
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var id = msgLire_().reduce(function (mx, m) { return Math.max(mx, m.id); }, 0) + 1;
    msgFeuille_(true).appendRow([id, maintenant_(), AUTO_PAR, code, auj, Utilities.formatDate(new Date(), TZ, 'HH:mm').replace(':', 'h'), 'message', texte, 'oui']);
  } finally { lock.releaseLock(); }
  return true;
}
function dernierRapportDe_(code, raps) {
  var l = raps.filter(function (r) { return String(r.station) === code && !estAnnule(r); }).sort(function (a, b) {
    var da = iso(a.date_rapport), db = iso(b.date_rapport); if (da !== db) return da < db ? -1 : 1;
    return (ORDRE_PERIODE[String(a.periode || '')] || 0) - (ORDRE_PERIODE[String(b.periode || '')] || 0);
  });
  return l.length ? l[l.length - 1] : null;
}
function rappelsMatin_(auj) {
  var envoyes = [], raps = rapportsEffectifs_();
  if (banqueOuverte_(auj)) {
    var demainFerme = !banqueOuverte_(sugPlus_(auj, 1));
    stationsSuivies_().forEach(function (s) {
      var code = String(s.code), r = dernierRapportDe_(code, raps), seuil = DEP_SEUILS[code] || DEP_SEUIL;
      if (!r || iso(r.date_rapport) < sugPlus_(auj, -4) || n147_(r.counted_cash) <= seuil) return;
      if (msgAuto_(code, demainFerme ? TXT_DEPOT_VEILLE : TXT_DEPOT, false)) envoyes.push(code);
    });
    if (envoyes.length) pushReveiller_();
  }
  journal_({ id: 'AUTO', nom: AUTO_PAR }, 'rappel-depot', envoyes.join(',') || 'aucun');
  // Courriel P1 (direction seulement) : dépôts sans bordereau depuis plus d'un jour, et caisse au-dessus du seuil depuis 2 jours de banque.
  var dep = depControle_(10).depots.filter(function (d) { return (d.statut === 'manque' || d.statut === 'ecart') && d.date <= sugPlus_(auj, -2); });
  var lourdes = [], jb = [], d = sugPlus_(auj, -1);
  while (jb.length < 2 && d > sugPlus_(auj, -10)) { if (banqueOuverte_(d)) jb.push(d); d = sugPlus_(d, -1); }
  if (jb.length === 2) stationsSuivies_().forEach(function (s) {
    var code = String(s.code), seuil = DEP_SEUILS[code] || DEP_SEUIL;
    var r = dernierRapportDe_(code, raps.filter(function (x) { return iso(x.date_rapport) <= jb[1]; }));
    if (!r || iso(r.date_rapport) < sugPlus_(jb[1], -3) || n147_(r.counted_cash) <= seuil) return;
    var depuis = raps.filter(function (x) { return String(x.station) === code && !estAnnule(x) && iso(x.date_rapport) >= jb[1]; });
    var preuve = depuis.some(function (x) { return n147_(x.bank_deposit) > 0 || n147_(x.counted_cash) <= seuil; }) || bdLire_(3000).some(function (b) { return b.station === code && b.date_depot >= jb[1]; });
    if (!preuve) lourdes.push({ nom: String(s.nom), date: iso(r.date_rapport), caisse: n147_(r.counted_cash) });
  });
  if (!dep.length && !lourdes.length) return;
  var f = function (x) { return Number(x).toLocaleString('fr-FR').replace(/ | /g, ' '); };
  var corps = 'RRD – Dépôts à vérifier (P1)\n\n';
  if (dep.length) corps += 'Dépôts écrits dans un rapport, sans bordereau correspondant :\n' + dep.map(function (x) {
    return '• ' + x.nom + ' – rapport du ' + jFr_(x.date) + ' : dépôt ' + f(x.depot) + ' HTD' + (x.statut === 'ecart' ? ' (bordereau(x) reçu(s) pour un autre montant, écart ' + f(x.ecart) + ' HTD)' : ' (aucun bordereau)');
  }).join('\n') + '\n\n';
  if (lourdes.length) corps += 'Caisse au-dessus du seuil sans dépôt depuis 2 jours de banque :\n' + lourdes.map(function (x) { return '• ' + x.nom + ' – caisse ' + f(x.caisse) + ' HTD au rapport du ' + jFr_(x.date); }).join('\n') + '\n\n';
  corps += 'Détail : application RRD, tableau de bord, onglet « 🚨 Alertes ». Aucun message n\'a été envoyé aux stations pour ces points.';
  p1APoster_('RRD – P1 – Dépôts à vérifier – ' + jFr_(auj), corps);
  journal_({ id: 'AUTO', nom: AUTO_PAR }, 'P1-depots', dep.length + ' dépôt(s), ' + lourdes.length + ' caisse(s)');
}
/* Ce projet n'a pas le droit d'envoyer des courriels : le P1 est posé dans l'onglet « P1 à envoyer » du classeur Activity Log,
 * et le projet « RRD AUTOMATISATIONS » (qui a Gmail) l'envoie à son passage de chaque heure, puis note l'heure d'envoi. */
function p1APoster_(sujet, corps) {
  if (!liensRrd_()) return;   // m1.58 : la file des courriels P1 est dans l'Activity Log de RRD (Kado : alertes dans l'application seulement)
  try {
    var ss = SpreadsheetApp.openById(ACTIVITE_ID), sh = ss.getSheetByName('P1 à envoyer');
    if (!sh) { sh = ss.insertSheet('P1 à envoyer'); sh.appendRow(['cree_le', 'a', 'sujet', 'corps', 'envoye_le', 'source']); sh.setFrozenRows(1); }
    sh.appendRow([maintenant_(), DIR_COURRIELS.join(','), sujet, corps, '', 'RRD – Rapport de fermeture (Mobile.gs ' + MOBILE_VERSION + ')']);
  } catch (e) { console.error(e && e.stack || e); }
}
function rappelsSoir_(auj) {
  var fermeture = prop_('HEURE_FERMETURE') || '17:30';
  if (fermeture !== '17:30') return;   // le texte approuvé dit 5:30 ; avec un autre horaire, pas de message (il faudrait un nouveau texte approuvé)
  var limite = Utilities.formatDate(new Date(new Date('2000-01-01T' + fermeture + ':00Z').getTime() - 10 * 60000), 'UTC', 'HH:mm'), envoyes = [];
  var raps = rapportsEffectifs_().filter(function (r) { return !estAnnule(r) && iso(r.date_rapport) === auj; });
  stationsSuivies_().forEach(function (s) {
    var code = String(s.code); if (code === 'M83') return;   // Mahotière : jamais (règle d'avant)
    var siens = raps.filter(function (r) { return String(r.station) === code && String(r.periode || '') !== 'AM'; });
    if (!siens.length) return;
    var tot = siens.every(function (r) { return jourSoumis_(r.soumis_le) === auj && heureSoumis_(r.soumis_le) && heureSoumis_(r.soumis_le) < limite; });
    if (tot && msgAuto_(code, TXT_TOT, true)) envoyes.push(code);
  });
  if (envoyes.length) pushReveiller_();
  journal_({ id: 'AUTO', nom: AUTO_PAR }, 'rappel-heures', envoyes.join(',') || 'aucun');
}

/* ---------------- 3. Transferts d'un camion à un autre ---------------- */
/* m1.63 : code d'un transfert entre camions = 2 lettres du téléphone + compteur (2) + caractère de contrôle (Luhn mod 32).
 * Fait sur le téléphone qui donne, sans signal ; une faute de frappe est vue tout de suite sur le téléphone qui reçoit. */
var TR_ALPHA = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function trCodeNet_(v) { return String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, ''); }
function trCodeOk_(c) {
  c = trCodeNet_(c); if (c.length !== 5) return false;
  var sum = 0, f = 1;
  for (var i = c.length - 1; i >= 0; i--) { var k = TR_ALPHA.indexOf(c.charAt(i)); if (k < 0) return false; var a = f * k; f = f === 1 ? 2 : 1; sum += Math.floor(a / 32) + a % 32; }
  return sum % 32 === 0;
}
function camTransferts_(ops) {   // chaque transfert avec sa réception (ou non) — par n° du transfert, ou par son code (m1.63)
  var rec = {}, parCode = {};
  ops.forEach(function (o) { if (o.genre === 'reception' && !o.annule) { if (o.bon_no) rec[o.bon_no] = o; else if (o.recu_no) parCode[o.recu_no] = o; } });
  return ops.filter(function (o) { return o.genre === 'transfert' && !o.annule; }).map(function (o) {
    var dest = String(o.client_id || '').replace(/^CAM:/, ''), pc = o.recu_no && parCode[o.recu_no], r = rec[o.id] || (pc && pc.camion === dest ? pc : null);   // par code : seulement le camion choisi
    return { id: o.id, cid: o.cid, date: o.date, heure: o.pris_le.slice(11, 16), de: o.camion, vers: dest, vers_nom: o.client, gallons: o.gallons, fichier: o.fichier_id, note: o.note, code: o.recu_no || '',
      recu: !!r, recu_gal: r ? r.gallons : '', recu_le: r ? r.pris_le : '', recu_par: r ? (r.detail === 'confirmé par le bureau' ? 'bureau' : 'camion') : '', recu_fichier: r ? r.fichier_id : '',
      ecart: r ? Math.round(((Number(r.gallons) || 0) - (Number(o.gallons) || 0)) * 100) / 100 : '' };
  });
}
function camReceptionsSeules_(ops) {   // m1.63 : réceptions faites avec un code dont le transfert n'est pas (encore) au bureau
  var codes = {}; ops.forEach(function (o) { if (o.genre === 'transfert' && !o.annule && o.recu_no) codes[o.recu_no] = String(o.client_id || '').replace(/^CAM:/, ''); });
  return ops.filter(function (o) { return o.genre === 'reception' && !o.annule && !o.bon_no && o.recu_no && codes[o.recu_no] !== o.camion; })
    .map(function (o) { return { id: o.id, date: o.date, heure: o.pris_le.slice(11, 16), camion: o.camion, code: o.recu_no, gallons: o.gallons, note: o.note }; });
}
function camTransfertConfirmer_(ctx, p) {
  var ops = camOps_(8000), t = camTransferts_(ops).filter(function (x) { return x.id === String(p.id || ''); })[0];
  if (!t) throw new UserError('Transfert introuvable.');
  if (t.recu) throw new UserError('Ce transfert est déjà confirmé.');
  var gal = Number(phNombre_(String(p.gallons || '')));
  if (!(gal > 0)) throw new UserError('Écrivez les gallons reçus.');
  var motif = String(p.note || '').trim().slice(0, 150);
  if (!motif) throw new UserError('Écrivez comment vous savez que le camion a reçu ce propane (ex. appel du chauffeur, photo reçue).');
  var src = camDe_(t.de) || { nom: t.de }, lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var sh = camFeuille_(COP_ONGLET, COP_ENTETES), n = sh.getLastRow(), now = maintenant_();
    sh.appendRow(['C' + Utilities.formatDate(new Date(), TZ, 'yyMMdd') + '-' + n, 'reception', msgJour_(0), t.vers, 'CAM:' + t.de, src.nom, gal, '', '', '', '', CURRENCY, t.id, '', 'confirmé par le bureau', '', '', '', now, now, '', ctx.id, 'BUR' + Date.now().toString(36), '',
      'Confirmé par ' + ctx.nom + ' : ' + motif]);
    journal_(ctx, 'camion-transfert-confirme', t.id + ' ' + gal + ' gal');
  } finally { lock.releaseLock(); }
  return camListe_(p.vue || {});
}

/* ---------------- 4. Alertes (tableau de bord) ---------------- */
function alertes_() {
  var auj = msgJour_(0), hier = msgJour_(-1), hm = Utilities.formatDate(new Date(), TZ, 'HH:mm'), out = { calcule_le: maintenant_(), aujourdhui: auj, sections: [] };
  var ajouter = function (titre, niveau, lignes, onglet) { if (lignes.length) out.sections.push({ titre: titre, niveau: niveau, lignes: lignes, onglet: onglet || '' }); };
  var essai = function (f) { try { f(); } catch (e) { console.error(e && e.stack || e); out.sections.push({ titre: 'Erreur de calcul', niveau: 'P3', lignes: [String(e && e.message || e)] }); } };
  var raps = rapportsEffectifs_().filter(function (r) { return !estAnnule(r); });
  var pz = null; essai(function () { var b = pauseBureau_(); out.pause = b.pause; out.pauses = b.pauses; pz = b.pause; });   // m1.70 : pause (crise)
  if (!pz) essai(function () {   // rapports manquants (m1.70 : les jours en pause ne comptent pas)
    var l = [];
    stationsSuivies_().forEach(function (s) {
      var code = String(s.code), dern = dernierRapportDe_(code, raps), dd = dern ? iso(dern.date_rapport) : '', ref = dd;
      pauseLire_().forEach(function (p) { if (p.au && p.au >= ref && p.du <= sugPlus_(ref || p.du, 1)) ref = p.au; });   // pause juste après le dernier rapport
      if (ref < hier) l.push(String(s.nom) + ' : pas de rapport depuis ' + (dd ? 'le ' + jFr_(dd) : 'toujours') + (ref !== dd ? ' (pause jusqu\'au ' + jFr_(ref) + ')' : dd ? ' (' + sugJours_(dd, auj) + ' jours)' : ''));
      else if (ref === hier && hm >= '18:30') l.push(String(s.nom) + ' : rapport d\'aujourd\'hui pas encore reçu');
    });
    ajouter('Rapports de fermeture manquants', 'P1', l, 'rapports');
  });
  essai(function () {   // dépôts
    var c = depControle_(14), l = [];
    c.depots.filter(function (d) { return d.statut !== 'ok' && d.date < auj; }).forEach(function (d) {
      l.push(d.nom + ' – ' + jFr_(d.date) + ' : dépôt ' + d.depot + ' HTD ' + (d.statut === 'manque' ? 'sans bordereau' : d.statut === 'usd' ? '— bordereau en USD, à vérifier' : '— bordereau(x) d\'un autre montant (écart ' + d.ecart + ' HTD)'));
    });
    c.bordereaux_seuls.forEach(function (b) { l.push(b.nom + ' – ' + jFr_(b.date) + ' : bordereau ' + b.montant + ' ' + b.devise + ' (' + b.beneficiaire + ') sans dépôt dans un rapport'); });
    ajouter('Dépôts et bordereaux', 'P1', l, 'bordereaux');
  });
  essai(function () {   // argent à confirmer (remis au bureau, en main)
    var a = argListe_(), l = a.ouverts.filter(function (x) { return x.jours >= 2; }).slice(0, 30).map(function (x) {
      return x.nom + ' – ' + jFr_(x.date) + ' : ' + x.ouvert + ' HTD ' + (x.lieu === 'depot' ? 'déposé (à vérifier)' : x.lieu === 'bureau' ? 'remis au bureau' : 'gardé en main') + ' par ' + x.tenu_par + ' — ' + x.jours + ' jours';
    });
    ajouter('Argent pas encore confirmé (2 jours ou plus)', 'P2', l, 'argent');
  });
  essai(function () {   // camions
    var ops = camOps_(8000), l = [];
    camTransferts_(ops).filter(function (t) { return t.de !== CAM_TEST && (!t.recu || t.ecart); }).forEach(function (t) {
      var dn = (camDe_(t.de) || { nom: t.de }).nom;
      if (!t.recu && sugJours_(t.date, auj) >= 1) l.push('Transfert ' + dn + ' → ' + t.vers_nom + ' du ' + jFr_(t.date) + ' : ' + t.gallons + ' gal, pas encore confirmé par le camion qui reçoit');
      else if (t.recu && Math.abs(t.ecart) >= 1) l.push('Transfert ' + dn + ' → ' + t.vers_nom + ' du ' + jFr_(t.date) + ' : ' + t.gallons + ' gal envoyés, ' + t.recu_gal + ' reçus (écart ' + t.ecart + ')');
    });
    camReceptionsSeules_(ops).filter(function (x) { return x.camion !== CAM_TEST && sugJours_(x.date, auj) >= 1; }).forEach(function (x) {   // m1.63
      l.push((camDe_(x.camion) || { nom: x.camion }).nom + ' a reçu ' + x.gallons + ' gal le ' + jFr_(x.date) + ' avec le code ' + x.code + ', mais le transfert du camion qui donne n\'est pas arrivé au bureau');
    });
    camRapportsVue_(msgJour_(-7), hier, '').filter(function (r) { return !r.fait && !enPause_(r.date); }).forEach(function (r) { l.push(r.camion_nom + ' – ' + jFr_(r.date) + ' : opérations sans rapport du jour'); });   // m1.70 : pas pendant une pause
    camRapportsVue_(msgJour_(-7), hier, '').filter(function (r) { return r.fait && Math.abs(Number(r.difference) || 0) >= 1; }).forEach(function (r) { l.push(r.camion_nom + ' – ' + jFr_(r.date) + ' : écart d\'argent ' + r.difference + ' HTD'); });
    ajouter('Camions', 'P2', l, 'camion');
  });
  if (!pz) essai(function () {   // photos et manomètre du jour (m1.70 : pas pendant une pause)
    var ps = photosSuivi_({}), l = [];
    ps.stations.filter(function (s) { return s.suivie && s.code !== STATION_FORMATION; }).forEach(function (s) {
      var m = [];
      if (s.manquantes && s.manquantes.length) m.push(s.manquantes.length + ' heure(s) de photos manquante(s)');
      if (s.jauge.ouvManque) m.push('manomètre d\'ouverture');
      if (s.jauge.ferManque) m.push('manomètre de fermeture');
      if (m.length) l.push(s.nom + ' : ' + m.join(', '));
    });
    ajouter('Photos d\'aujourd\'hui', 'P3', l, 'photos');
  });
  essai(function () {   // demandes du site
    var l = [], st = demandesListe_().nouvelles, lv = livListe_().nouvelles, cd = rhLire_(RHC).filter(function (c) { return c.statut === 'nouvelle'; }).length;
    if (st) l.push(st + ' demande(s) pour ouvrir une station');
    if (lv) l.push(lv + ' demande(s) de livraison en vrac');
    if (cd) l.push(cd + ' candidature(s) à regarder');
    ajouter('Demandes reçues par le site', 'P2', l, 'demandes');
  });
  if (liensRrd_()) essai(function () {   // lignes P1/P2 du « Digest du soir » (contrôles automatiques), 2 derniers jours
    var sh = SpreadsheetApp.openById(ACTIVITE_ID).getSheetByName('Digest du soir'); if (!sh || sh.getLastRow() < 2) return;
    var n = sh.getLastRow(), from = Math.max(2, n - 300), v = sh.getRange(from, 1, n - from + 1, Math.min(8, sh.getLastColumn())).getValues(), l = [];
    v.forEach(function (r) {
      var d = r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd') : String(r[0]).slice(0, 10), txt = r.slice(1).map(String).join(' ').replace(/\s+/g, ' ').trim();
      if (d >= hier && /\bP[12]\b/.test(txt)) l.push(jFr_(d) + ' – ' + txt.slice(0, 220));
    });
    ajouter('Contrôles automatiques (P1/P2)', 'P2', l.slice(-25), '');
  });
  var ordre = { P1: 0, P2: 1, P3: 2 }; out.sections.sort(function (a, b) { return ordre[a.niveau] - ordre[b.niveau]; });
  out.total = out.sections.reduce(function (s, x) { return s + x.lignes.length; }, 0);
  return out;
}

/* ---------------- 5. Site redrebel.us : livraison en vrac ---------------- */
var LIV_ONGLET = 'Demandes livraison (site)';
var LIV_ENTETES = ['id', 'recu_le', 'nom', 'entreprise', 'telephone', 'email', 'zone', 'genre', 'gallons', 'frequence', 'message', 'langue', 'statut', 'suivi_par', 'suivi_le', 'note'];
var LIV_GENRES = { commerce: 'commerce / restaurant', industrie: 'industrie / usine', station: 'station de remplissage', institution: 'école, hôpital, institution', maison: 'maison / résidence', autre: 'autre' };
var LIV_FREQ = { une: 'une seule fois', semaine: 'chaque semaine', mois: 'chaque mois', besoin: 'selon le besoin' };
function limitePublic_(cle, max) {
  var cache = CacheService.getScriptCache(), k = cle + '_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMddHH'), n = Number(cache.get(k) || 0);
  if (n >= max) throw new UserError('trop', 'TROP');
  cache.put(k, String(n + 1), 3700);
}
function demandeLivraison_(p) {
  if (String(p.site || '').trim()) return { recu: true };   // piège à robots
  var nom = dmsTexte_(p.nom, 80), ent = dmsTexte_(p.entreprise, 80), tel = telPropre_(p.telephone), mail = dmsTexte_(p.email, 80), zone = dmsTexte_(p.zone, 80), msg = dmsTexte_(p.message, 1000);
  var genre = LIV_GENRES[String(p.genre || '')] || '', freq = LIV_FREQ[String(p.frequence || '')] || '', gal = dmsTexte_(p.gallons, 20), langue = ['fr', 'ht', 'en'].indexOf(String(p.langue)) >= 0 ? String(p.langue) : 'fr';
  if (nom.length < 2) throw new UserError('nom', 'INVALIDE');
  if (String(tel).replace(/[^0-9]/g, '').length < 8) throw new UserError('telephone', 'INVALIDE');
  if (zone.length < 2) throw new UserError('zone', 'INVALIDE');
  if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail.replace(/^’/, ''))) throw new UserError('email', 'INVALIDE');
  if (!genre) throw new UserError('genre', 'INVALIDE');
  limitePublic_('liv', 30);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = camFeuille_(LIV_ONGLET, LIV_ENTETES), der = sh.getLastRow(), deja = false;
    if (der >= 2) sh.getRange(Math.max(2, der - 19), 1, Math.min(20, der - 1), 7).getValues().forEach(function (r) {
      var le = r[1] instanceof Date ? Utilities.formatDate(r[1], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[1]);
      if (String(r[4]) === tel && String(r[6]) === zone && le.slice(0, 13) === maintenant_().slice(0, 13)) deja = true;
    });
    var idDl = 'DL-' + Utilities.formatDate(new Date(), TZ, 'yyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 90 + 10);
    if (!deja) sh.appendRow([idDl, maintenant_(), nom, ent, tel, mail, zone, genre, gal, freq, msg, langue, 'nouvelle', '', '', '']);
  } finally { lock.releaseLock(); }
  if (!deja) siteCourriel_('Site — demande de livraison en vrac : ' + (ent || nom) + ' (' + idDl + ')',
    [['Demande', idDl], ['Reçue le', maintenant_()], ['Nom', nom], ['Entreprise', ent], ['Téléphone', tel], ['Courriel', mail], ['Zone', zone], ['Type de client', genre], ['Gallons', gal], ['Fréquence', freq], ['Langue du site', SITE_LANGUES[langue]], ['Message', msg ? '\n' + msg : ''],
     ['Dans l\'application', 'Tableau de bord › demandes de livraison']], mail);
  return { recu: true };
}
function livListe_() {
  var sh = camFeuille_(LIV_ONGLET, LIV_ENTETES);
  var l = camLignes_(sh, LIV_ENTETES.length).map(function (r, i) {
    var o = { ligne: i + 2 }; LIV_ENTETES.forEach(function (k, j) { o[k] = r[j] instanceof Date ? Utilities.formatDate(r[j], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[j] === null ? '' : r[j]); }); return o;
  }).filter(function (o) { return o.id; }).reverse();
  return { livraisons: l, statuts: DMS_STATUTS, nouvelles: l.filter(function (o) { return o.statut === 'nouvelle'; }).length };
}
function livStatut_(ctx, p) {
  var st = String(p.statut || ''), note = dmsTexte_(p.note, 300);
  if (DMS_STATUTS.indexOf(st) < 0) throw new UserError('Statut inconnu.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var d = livListe_().livraisons.filter(function (x) { return x.id === String(p.id || ''); })[0];
    if (!d) throw new UserError('Demande introuvable. Actualisez la page.');
    camFeuille_(LIV_ONGLET, LIV_ENTETES).getRange(d.ligne, 13, 1, 4).setValues([[st, ctx.nom, maintenant_(), note ? (d.note ? d.note + ' ; ' : '') + note : d.note]]);
    journal_(ctx, 'demande-livraison', d.id + ' → ' + st);
  } finally { lock.releaseLock(); }
  return livListe_();
}

/* ---------------- 6. Ressources humaines ---------------- */
var RHP = { nom: 'RH Postes', entetes: ['id', 'cree_le', 'par', 'titre', 'genre', 'lieu', 'description', 'exigences', 'titre_ht', 'description_ht', 'titre_en', 'description_en', 'ouvert', 'ferme_le', 'note'] };
var RHC = { nom: 'RH Candidatures', entetes: ['id', 'recu_le', 'poste_id', 'poste', 'nom', 'telephone', 'email', 'zone', 'experience', 'permis', 'disponible', 'message', 'langue', 'cv_id', 'cv_nom', 'accord',
  'statut', 'entretien_le', 'score', 'notes', 'suivi_par', 'suivi_le', 'employe_id', 'source'] };
var RHE = { nom: 'RH Employés', entetes: ['id', 'cree_le', 'par', 'nom', 'prenom', 'telephone', 'email', 'poste', 'affectation', 'date_embauche', 'statut', 'date_depart', 'motif_depart', 'contact_urgence',
  'salaire', 'devise', 'periodicite', 'accueil', 'candidature_id', 'notes', 'modifie_le', 'modifie_par'] };
var RHD = { nom: 'RH Dossier', entetes: ['id', 'le', 'par', 'employe_id', 'type', 'date', 'debut', 'fin', 'detail', 'fichier_id', 'fichier_nom', 'annule'] };
var RH_GENRES = ['Pompiste-caissier(ère)', 'Chauffeur de camion-citerne', 'Aide-chauffeur', 'Gérant(e) de station', 'Bureau / comptabilité', 'Entretien / mécanique', 'Magasinier(ère)', 'Agent(e) administratif(ve) et service client', 'Commercial(e) – ventes aux entreprises', 'Superviseur(e) des opérations', 'Autre'];   // même liste que le site (src-site/build.js, GENRES)
var RH_STATUTS_C = ['nouvelle', 'présélection', 'entretien', 'retenue', 'embauchée', 'refusée', 'archivée'];
var RH_STATUTS_E = ['actif', 'en congé', 'suspendu', 'parti'];
var RH_EVENEMENTS = ['embauche', 'affectation', 'formation', 'félicitation', 'avertissement', 'retard', 'absence', 'congé', 'maladie', 'salaire', 'document', 'note', 'sortie'];
var RH_ACCUEIL = [['contrat', 'Contrat signé'], ['piece', 'Pièce d\'identité (copie)'], ['photo', 'Photo'], ['urgence', 'Contact en cas d\'urgence'], ['code', 'Code de l\'application RRD'],
  ['securite', 'Formation sécurité propane'], ['caisse', 'Formation caisse et rapport'], ['uniforme', 'Uniforme / badge']];
var RH_FICHIERS = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };

function rhFeuille_(def) { var sh = camFeuille_(def.nom, def.entetes); camEntetes_(sh, def.entetes); return sh; }
function rhLire_(def) {
  var sh = rhFeuille_(def);
  return camLignes_(sh, def.entetes.length).map(function (r, i) {
    var o = { ligne: i + 2 }; def.entetes.forEach(function (k, j) { o[k] = r[j] instanceof Date ? Utilities.formatDate(r[j], TZ, k === 'le' || /_le$/.test(k) ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd') : String(r[j] === null ? '' : r[j]); }); return o;
  }).filter(function (o) { return o.id; });
}
function rhEcrire_(def, ligne, o) { rhFeuille_(def).getRange(ligne, 1, 1, def.entetes.length).setValues([def.entetes.map(function (k) { return o[k] === undefined ? '' : o[k]; })]); }
function rhAjouter_(def, o) { rhFeuille_(def).appendRow(def.entetes.map(function (k) { return o[k] === undefined ? '' : o[k]; })); }
function rhId_(prefixe, l) { var mx = 0; l.forEach(function (x) { var m = String(x.id).match(/(\d+)$/); if (m) mx = Math.max(mx, Number(m[1])); }); return prefixe + ('000' + (mx + 1)).slice(-4); }
function rhT_(v, max) { return dmsTexte_(v, max); }
function telPropre_(v) { return String(v === undefined || v === null ? '' : v).replace(/[^0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30); }   // chiffres seulement : jamais « + » au début (formule)
function rhDate_(v) { var s = String(v || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; }
function rhDossierDrive_(sous) {
  var props = PropertiesService.getScriptProperties(), cle = 'RH_DOSSIER_' + sous, id = props.getProperty(cle);
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  var racine = null, rid = props.getProperty('RH_RACINE');
  if (rid) { try { racine = DriveApp.getFolderById(rid); } catch (e) { } }
  if (!racine) { racine = DriveApp.createFolder(nomReseau_('RRD – Ressources humaines (privé)')); props.setProperty('RH_RACINE', racine.getId()); }
  var it = racine.getFoldersByName(sous), d = it.hasNext() ? it.next() : racine.createFolder(sous);
  props.setProperty(cle, d.getId()); return d;
}
function rhFichierGarder_(dataUrl, sous, nomBase, desc) {   // renvoie [id, nom] ou ['', ''] ; PDF, JPG ou PNG, 4 Mo au plus
  var m = String(dataUrl || '').match(/^data:([a-z\/]+);base64,(.+)$/);
  if (!m) return ['', ''];
  if (!RH_FICHIERS[m[1]]) throw new UserError('fichier', 'FICHIER');
  var octets = Utilities.base64Decode(m[2]);
  if (octets.length > 4 * 1024 * 1024) throw new UserError('fichier', 'FICHIER');
  var nom = nomBase.replace(/[^\wÀ-ÿ .-]+/g, '_').slice(0, 80) + '.' + RH_FICHIERS[m[1]];
  var f = rhDossierDrive_(sous).createFile(Utilities.newBlob(octets, m[1], nom));
  f.setDescription(desc); return [f.getId(), nom];
}

/** Public : postes ouverts, pour la page « Emplois » du site (sans le lieu, qui reste interne : pas de ville sur le site). */
function postesPublic_() {
  var cache = CacheService.getScriptCache(), c = cache.get('postes_public');
  if (c) return JSON.parse(c);
  var o = { postes: rhLire_(RHP).filter(function (x) { return estVrai_(x.ouvert); }).map(function (x) {
    return { id: x.id, genre: x.genre, titre: { fr: x.titre, ht: x.titre_ht, en: x.titre_en }, description: { fr: x.description, ht: x.description_ht, en: x.description_en }, exigences: x.exigences };
  }) };
  try { cache.put('postes_public', JSON.stringify(o), 600); } catch (e) { }
  return o;
}
/** Public : une candidature envoyée par le site (CV facultatif). */
function candidature_(p) {
  if (String(p.site || '').trim()) return { recu: true };
  var nom = rhT_(p.nom, 80), tel = telPropre_(p.telephone), mail = rhT_(p.email, 80), zone = rhT_(p.zone, 80), exp = rhT_(p.experience, 1000), msg = rhT_(p.message, 1000);
  var permis = ['oui', 'non'].indexOf(String(p.permis)) >= 0 ? String(p.permis) : '', dispo = rhT_(p.disponible, 60), langue = ['fr', 'ht', 'en'].indexOf(String(p.langue)) >= 0 ? String(p.langue) : 'fr';
  if (nom.length < 2) throw new UserError('nom', 'INVALIDE');
  if (String(tel).replace(/[^0-9]/g, '').length < 8) throw new UserError('telephone', 'INVALIDE');
  if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail.replace(/^’/, ''))) throw new UserError('email', 'INVALIDE');
  if (zone.length < 2) throw new UserError('zone', 'INVALIDE');
  if (p.accord !== true) throw new UserError('accord', 'INVALIDE');
  var postes = rhLire_(RHP), poste = postes.filter(function (x) { return x.id === String(p.poste_id || '') && estVrai_(x.ouvert); })[0];
  var titre = poste ? poste.titre : (RH_GENRES.indexOf(String(p.genre || '')) >= 0 ? 'Candidature spontanée – ' + p.genre : 'Candidature spontanée');
  limitePublic_('cand', 40);
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var l = rhLire_(RHC), hier = Utilities.formatDate(new Date(Date.now() - 864e5), TZ, 'yyyy-MM-dd HH:mm:ss');
    if (l.some(function (c) { return c.telephone === tel && c.poste === titre && c.recu_le >= hier; })) return { recu: true, deja: true };
    var id = rhId_('CA-', l), cv = rhFichierGarder_(p.cv, 'Candidatures', id + ' ' + nom, 'Candidature ' + id + ' — ' + nom + ' — ' + titre);
    rhAjouter_(RHC, { id: id, recu_le: maintenant_(), poste_id: poste ? poste.id : '', poste: titre, nom: nom, telephone: tel, email: mail, zone: zone, experience: exp, permis: permis, disponible: dispo,
      message: msg, langue: langue, cv_id: cv[0], cv_nom: cv[1], accord: 'oui ' + maintenant_(), statut: 'nouvelle', source: 'site redrebel.us' });
  } finally { lock.releaseLock(); }
  var pj = [];
  try { if (cv[0]) pj.push(DriveApp.getFileById(cv[0]).getBlob()); } catch (e) { console.error(e && e.stack || e); }
  siteCourriel_('Site — candidature : ' + titre + ' — ' + nom + ' (' + id + ')',
    [['Candidature', id], ['Reçue le', maintenant_()], ['Poste', titre], ['Nom', nom], ['Téléphone', tel], ['Courriel', mail], ['Habite', zone], ['Permis de conduire', permis], ['Disponible à partir de', dispo],
     ['Expérience', exp ? '\n' + exp : ''], ['Message', msg ? '\n' + msg : ''], ['CV', cv[0] ? 'joint (' + cv[1] + ')' : 'aucun'], ['Langue du site', SITE_LANGUES[langue]],
     ['Dans l\'application', 'Tableau de bord › 👥 RH']], mail, pj);
  return { recu: true };
}

/** Tableau de bord : tout le RH. La comptabilité voit tout (salaires compris) mais ne change rien. */
function rhBureau_(ctx) {
  var noms = {}; stations_().forEach(function (s) { noms[String(s.code)] = String(s.nom); }); camions_().forEach(function (c) { noms['CAM:' + c.code] = '🚚 ' + c.nom; }); noms.BUREAU = 'Bureau';
  var emp = rhLire_(RHE), dos = rhLire_(RHD).filter(function (d) { return !estVrai_(d.annule); }), auj = msgJour_(0);
  var parEmp = {}; dos.forEach(function (d) { (parEmp[d.employe_id] = parEmp[d.employe_id] || []).push(d); });
  return {
    peut_modifier: ctx.role === 'management', aujourdhui: auj,
    genres: RH_GENRES, statuts_c: RH_STATUTS_C, statuts_e: RH_STATUTS_E, evenements: RH_EVENEMENTS, accueil: RH_ACCUEIL,
    affectations: stations_().filter(function (s) { return estVrai_(s.actif) && String(s.code) !== STATION_FORMATION; }).map(function (s) { return { code: String(s.code), nom: String(s.nom) }; })
      .concat(camions_().filter(function (c) { return c.actif && c.code !== CAM_TEST; }).map(function (c) { return { code: 'CAM:' + c.code, nom: '🚚 ' + c.nom }; })).concat([{ code: 'BUREAU', nom: 'Bureau' }]),
    postes: rhLire_(RHP).reverse(),
    candidatures: rhLire_(RHC).reverse().map(function (c) { c.a_cv = !!c.cv_id; delete c.cv_id; return c; }),
    employes: emp.map(function (e) {
      var ev = parEmp[e.id] || [], conge = ev.filter(function (d) { return (d.type === 'congé' || d.type === 'maladie') && d.debut && d.debut <= auj && (!d.fin || d.fin >= auj); })[0];
      e.affectation_nom = noms[e.affectation] || e.affectation; e.nb_dossier = ev.length; e.en_conge = conge ? (conge.fin ? 'jusqu\'au ' + jFr_(conge.fin) : 'oui') : '';
      e.avertissements = ev.filter(function (d) { return d.type === 'avertissement' && d.date >= msgJour_(-365); }).length;
      e.anciennete_j = e.date_embauche ? sugJours_(e.date_embauche, auj) : '';
      return e;
    }).sort(function (a, b) { return (a.statut === 'parti') - (b.statut === 'parti') || (a.affectation_nom < b.affectation_nom ? -1 : a.affectation_nom > b.affectation_nom ? 1 : (a.nom < b.nom ? -1 : 1)); })
  };
}
function rhPoste_(ctx, p) {
  var titre = rhT_(p.titre, 100), genre = RH_GENRES.indexOf(String(p.genre)) >= 0 ? String(p.genre) : 'Autre';
  if (titre.length < 3) throw new UserError('Écrivez le titre du poste.');
  if (/\b(carrefour|gona[iï]ves|l[ée]og[âa]ne|jacmel|mirago[âa]ne|petit-go[âa]ve|diquini|mahoti[èe]re|delmas|thor|arcachon)\b/i.test([p.titre, p.description, p.titre_ht, p.description_ht, p.titre_en, p.description_en, p.exigences].join(' ')))
    throw new UserError('Pas de nom de ville ou de station dans le texte publié sur le site (règle du propriétaire). Mettez le lieu dans la case « Lieu (interne) ».');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var l = rhLire_(RHP), x = l.filter(function (y) { return y.id === String(p.id || ''); })[0], ouvert = p.ouvert === false ? 'non' : 'oui';
    var o = x || { id: rhId_('PO-', l), cree_le: maintenant_(), par: ctx.nom };
    o.titre = titre; o.genre = genre; o.lieu = rhT_(p.lieu, 80); o.description = rhT_(p.description, 1500); o.exigences = rhT_(p.exigences, 800);
    o.titre_ht = rhT_(p.titre_ht, 100); o.description_ht = rhT_(p.description_ht, 1500); o.titre_en = rhT_(p.titre_en, 100); o.description_en = rhT_(p.description_en, 1500);
    if (o.ouvert === 'oui' && ouvert === 'non') o.ferme_le = maintenant_(); if (ouvert === 'oui') o.ferme_le = '';
    o.ouvert = ouvert;
    if (x) rhEcrire_(RHP, x.ligne, o); else rhAjouter_(RHP, o);
    journal_(ctx, 'rh-poste', o.id + ' ' + titre + ' (' + ouvert + ')');
  } finally { lock.releaseLock(); }
  try { CacheService.getScriptCache().remove('postes_public'); } catch (e) { }
  return rhBureau_(ctx);
}
function rhCandidature_(ctx, p) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var c = rhLire_(RHC).filter(function (y) { return y.id === String(p.id || ''); })[0];
    if (!c) throw new UserError('Candidature introuvable.');
    if (p.statut !== undefined) { if (RH_STATUTS_C.indexOf(String(p.statut)) < 0 || String(p.statut) === 'embauchée') throw new UserError('Statut impossible ici (pour embaucher, utilisez « Embaucher »).'); c.statut = String(p.statut); }
    if (p.entretien_le !== undefined) c.entretien_le = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(String(p.entretien_le)) ? String(p.entretien_le) : '';
    if (p.score !== undefined) c.score = ['', '1', '2', '3', '4', '5'].indexOf(String(p.score)) >= 0 ? String(p.score) : c.score;
    var note = rhT_(p.note, 500); if (note) c.notes = (c.notes ? c.notes + ' | ' : '') + msgJour_(0) + ' ' + ctx.nom + ' : ' + note;
    c.suivi_par = ctx.nom; c.suivi_le = maintenant_();
    rhEcrire_(RHC, c.ligne, c); journal_(ctx, 'rh-candidature', c.id + ' → ' + c.statut);
  } finally { lock.releaseLock(); }
  return rhBureau_(ctx);
}
function rhEmbaucher_(ctx, p) {
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var c = rhLire_(RHC).filter(function (y) { return y.id === String(p.id || ''); })[0];
    if (!c) throw new UserError('Candidature introuvable.');
    if (c.employe_id) throw new UserError('Déjà embauché(e) : fiche ' + c.employe_id + '.');
    var date = rhDate_(p.date_embauche) || msgJour_(0), aff = String(p.affectation || '').trim();
    if (!aff) throw new UserError('Choisissez la station, le camion ou le bureau.');
    var emp = rhLire_(RHE), id = rhId_('EMP-', emp), parts = c.nom.split(' ');
    rhAjouter_(RHE, { id: id, cree_le: maintenant_(), par: ctx.nom, nom: parts.length > 1 ? parts.slice(1).join(' ') : c.nom, prenom: parts.length > 1 ? parts[0] : '', telephone: c.telephone, email: c.email,
      poste: rhT_(p.poste, 80) || c.poste.replace(/^Candidature spontanée – ?/, ''), affectation: aff, date_embauche: date, statut: 'actif', accueil: '', candidature_id: c.id, modifie_le: maintenant_(), modifie_par: ctx.nom });
    rhAjouter_(RHD, { id: rhId_('EV-', rhLire_(RHD)), le: maintenant_(), par: ctx.nom, employe_id: id, type: 'embauche', date: date, detail: 'Embauche depuis la candidature ' + c.id + ' (' + c.poste + '), affectation ' + aff });
    c.statut = 'embauchée'; c.employe_id = id; c.suivi_par = ctx.nom; c.suivi_le = maintenant_(); rhEcrire_(RHC, c.ligne, c);
    journal_(ctx, 'rh-embauche', c.id + ' → ' + id);
  } finally { lock.releaseLock(); }
  return rhBureau_(ctx);
}
function rhEmploye_(ctx, p) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var l = rhLire_(RHE), e = l.filter(function (y) { return y.id === String(p.id || ''); })[0], nouveau = !e;
    if (nouveau) e = { id: rhId_('EMP-', l), cree_le: maintenant_(), par: ctx.nom, statut: 'actif' };
    var avant = JSON.stringify(e);
    ['nom', 'prenom', 'telephone', 'email', 'poste', 'contact_urgence', 'notes'].forEach(function (k) { if (p[k] !== undefined) e[k] = k === 'telephone' ? telPropre_(p[k]) : rhT_(p[k], k === 'notes' ? 1500 : 120); });
    if (p.affectation !== undefined) e.affectation = String(p.affectation || '').trim().slice(0, 20);
    if (p.date_embauche !== undefined) e.date_embauche = rhDate_(p.date_embauche);
    if (p.statut !== undefined) { if (RH_STATUTS_E.indexOf(String(p.statut)) < 0) throw new UserError('Statut inconnu.'); e.statut = String(p.statut); }
    if (p.salaire !== undefined) { var s = String(p.salaire).trim(); e.salaire = s === '' ? '' : Number(phNombre_(s)) || ''; }
    if (p.devise !== undefined) e.devise = ['HTG', 'HTD', 'USD'].indexOf(String(p.devise)) >= 0 ? String(p.devise) : 'HTG';
    if (p.periodicite !== undefined) e.periodicite = ['par mois', 'par quinzaine', 'par semaine', 'par jour'].indexOf(String(p.periodicite)) >= 0 ? String(p.periodicite) : 'par mois';
    if (p.accueil !== undefined) e.accueil = (p.accueil || []).filter(function (k) { return RH_ACCUEIL.some(function (a) { return a[0] === k; }); }).join(',');
    if (!e.nom || e.nom.length < 2) throw new UserError('Écrivez le nom.');
    e.modifie_le = maintenant_(); e.modifie_par = ctx.nom;
    if (nouveau) rhAjouter_(RHE, e); else if (JSON.stringify(e) !== avant) rhEcrire_(RHE, e.ligne, e);
    journal_(ctx, nouveau ? 'rh-employe+' : 'rh-employe', e.id + ' ' + e.nom);
  } finally { lock.releaseLock(); }
  return rhBureau_(ctx);
}
function rhEvenement_(ctx, p) {
  var type = String(p.type || '');
  if (RH_EVENEMENTS.indexOf(type) < 0) throw new UserError('Type inconnu.');
  var detail = rhT_(p.detail, 1000), date = rhDate_(p.date) || msgJour_(0), debut = rhDate_(p.debut), fin = rhDate_(p.fin);
  if (detail.length < 3 && type !== 'document') throw new UserError('Écrivez le détail.');
  if ((type === 'congé' || type === 'maladie') && !debut) throw new UserError('Écrivez la date de début.');
  if (fin && debut && fin < debut) throw new UserError('La fin est avant le début.');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var e = rhLire_(RHE).filter(function (y) { return y.id === String(p.employe_id || ''); })[0];
    if (!e) throw new UserError('Employé introuvable.');
    var id = rhId_('EV-', rhLire_(RHD)), f = ['', ''];
    try { f = rhFichierGarder_(p.fichier, 'Employés', e.id + ' ' + e.nom + ' ' + type + ' ' + date, 'Dossier ' + e.id + ' — ' + type + ' — ' + date); }
    catch (x) { throw new UserError('Fichier refusé : PDF, JPG ou PNG, 4 Mo au plus.'); }
    if (type === 'document' && !f[0]) throw new UserError('Ajoutez le fichier.');
    rhAjouter_(RHD, { id: id, le: maintenant_(), par: ctx.nom, employe_id: e.id, type: type, date: date, debut: debut, fin: fin, detail: detail, fichier_id: f[0], fichier_nom: f[1] });
    var maj = false;
    if (type === 'affectation' && p.affectation) { e.affectation = String(p.affectation).trim().slice(0, 20); maj = true; }
    if (type === 'sortie') { e.statut = 'parti'; e.date_depart = date; e.motif_depart = detail.slice(0, 200); maj = true; }
    if (type === 'salaire' && String(p.salaire || '').trim()) { e.salaire = Number(phNombre_(String(p.salaire))) || e.salaire; maj = true; }
    if (maj) { e.modifie_le = maintenant_(); e.modifie_par = ctx.nom; rhEcrire_(RHE, e.ligne, e); }
    journal_(ctx, 'rh-dossier', e.id + ' ' + type + ' ' + date);
  } finally { lock.releaseLock(); }
  return rhDossier_(ctx, { employe_id: p.employe_id });
}
function rhEvenementAnnuler_(ctx, p) {
  var d = rhLire_(RHD).filter(function (y) { return y.id === String(p.id || ''); })[0];
  if (!d) throw new UserError('Introuvable.');
  var motif = rhT_(p.motif, 150); if (!motif) throw new UserError('Écrivez la raison.');
  d.annule = 'oui ' + maintenant_() + ' ' + ctx.nom + ' : ' + motif; rhEcrire_(RHD, d.ligne, d);
  journal_(ctx, 'rh-dossier-annule', d.id);
  return rhDossier_(ctx, { employe_id: d.employe_id });
}
function rhDossier_(ctx, p) {
  var e = rhLire_(RHE).filter(function (y) { return y.id === String(p.employe_id || ''); })[0];
  if (!e) throw new UserError('Employé introuvable.');
  var c = e.candidature_id ? rhLire_(RHC).filter(function (y) { return y.id === e.candidature_id; })[0] : null;
  return { employe: e, candidature: c ? { id: c.id, poste: c.poste, recu_le: c.recu_le, a_cv: !!c.cv_id, experience: c.experience, notes: c.notes } : null,
    evenements: rhLire_(RHD).filter(function (d) { return d.employe_id === e.id; }).map(function (d) { d.a_fichier = !!d.fichier_id; delete d.fichier_id; return d; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }),
    peut_modifier: ctx.role === 'management', evenements_types: RH_EVENEMENTS, accueil: RH_ACCUEIL };
}
function rhFichier_(p) {   // CV d'une candidature (id = CA-…) ou pièce du dossier (id = EV-…)
  var id = String(p.id || ''), fid = '';
  if (/^CA-/.test(id)) fid = (rhLire_(RHC).filter(function (c) { return c.id === id; })[0] || {}).cv_id;
  else if (/^EV-/.test(id)) fid = (rhLire_(RHD).filter(function (d) { return d.id === id; })[0] || {}).fichier_id;
  if (!fid) throw new UserError('Pas de fichier.');
  var f = DriveApp.getFileById(fid), b = f.getBlob();
  return { nom: f.getName(), type: b.getContentType(), donnees: 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes()) };
}
/** 28/11/2026 (propriétaire) : plus de résumé détaillé par courriel chaque soir — la direction le voit dans l'application (onglets Alertes et Résumé du jour).
 * À lancer une fois depuis l'éditeur. Pour le remettre : installerResumeQuotidien(). */
function arreterResumeQuotidien() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'envoyerResumeAuto') { ScriptApp.deleteTrigger(t); n++; } });
  return n + ' déclencheur(s) « envoyerResumeAuto » retiré(s).';
}

/* ============================ Magasin : pièces et équipements (m1.50, 30/11/2026) ============================
 * Décision du propriétaire (30/11/2026) : un seul magasin à Carrefour pour les pièces et l'équipement qui bougent ;
 * l'équipement fixe reste à chaque station. Chaque article a une étiquette (QR ou code-barres), une photo et un endroit.
 * Tout mouvement est un scan : entrée (achat, avec la facture), sortie vers une station ou un camion (en route jusqu'à ce que
 * la station confirme), retour, déplacement, comptage, panne, réparé, mis au rebut. Le stock et l'endroit sont recalculés à partir
 * des mouvements ; rien n'est effacé. La valeur vient de la facture ; sans valeur, l'article est signalé, jamais deviné.
 * Pour l'essai : code MAG-0001 (« Magasin test »), plusieurs appareils, lié seulement à la station TST et au camion test.
 */
var MAG_LIEUX = { CARREFOUR: 'Magasin Carrefour', TEST: 'Magasin test (formation)' };
var MAG_TEST = 'TEST', MAG_CODE_TEST = 'MAG-0001';
var MAG_EQUIP_PILOTE = ['TST', 'CAM:TEST'];   // stations et camions qui voient « Équipement » pendant l'essai
var MAG_ART_ONGLET = 'Magasin articles';
var MAG_ART_ENTETES = ['id', 'magasin', 'genre', 'nom', 'categorie', 'code_barre', 'unite', 'serie', 'fixe', 'emplacement', 'seuil', 'photo_id', 'cree_le', 'cree_par', 'cid', 'note', 'actif', 'modifie_le', 'modifie_par'];
var MAG_MV_ONGLET = 'Magasin mouvements';
var MAG_MV_ENTETES = ['id', 'cid', 'le', 'magasin', 'genre', 'article', 'quantite', 'de', 'vers', 'valeur_unit', 'devise', 'facture_id', 'photo_id', 'lat', 'lon', 'par', 'note', 'statut', 'recu_le', 'recu_par',
  'annule', 'annule_le', 'annule_par', 'motif_annulation', 'valeur_source', 'valeur_par'];   // m1.51 : la direction peut annuler un mouvement (avec un motif) ou mettre la valeur (avec sa source)
var MAG_GENRES = ['entree', 'sortie', 'retour', 'deplacement', 'installation', 'comptage', 'panne', 'repare', 'rebut'];
var MAG_CATEGORIES = ['Pompe', 'Compteur', 'Régulateur', 'Vanne', 'Tuyau / flexible', 'Manomètre', 'Joint', 'Générateur', 'Électricité', 'Balance', 'Outil', 'Pièce de camion', 'Bonbonne GPL', 'Autre'];
var MAG_DEVISES = ['HTG', 'USD'];

function magDe_(station) {   // « MAG:CARREFOUR » → 'CARREFOUR', ou null
  var s = String(station || '').trim().toUpperCase();
  if (s.indexOf('MAG:') !== 0) return null;
  s = s.slice(4); return MAG_LIEUX[s] ? s : null;
}
function magTexte_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss') : String(v === null || v === undefined ? '' : v); }
function magLire_(nom, entetes) {
  var sh = camFeuille_(nom, entetes); camEntetes_(sh, entetes);
  var pr = PropertiesService.getScriptProperties(), cle = 'MAG_TEXTE_' + nom;
  if (!pr.getProperty(cle)) { sh.getRange(1, 1, sh.getMaxRows(), Math.max(entetes.length, sh.getMaxColumns())).setNumberFormat('@'); pr.setProperty(cle, '1'); }   // codes-barres comme « 0123 » gardés tels quels
  return camLignes_(sh, entetes.length).map(function (r, i) { var o = { _ligne: i + 2 }; entetes.forEach(function (h, k) { o[h] = magTexte_(r[k]); }); return o; });
}
function magMaj_(nom, entetes, ligne, champ, valeur) {
  var sh = camFeuille_(nom, entetes); camEntetes_(sh, entetes);
  var j = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String).indexOf(champ);
  if (j < 0) throw new Error('Colonne manquante : ' + champ);
  sh.getRange(ligne, j + 1).setValue(valeur);
}
function magArticles_() { return magLire_(MAG_ART_ONGLET, MAG_ART_ENTETES); }
function magMouvements_() { return magLire_(MAG_MV_ONGLET, MAG_MV_ENTETES); }
function magNum_(v) { var n = phNombre_(v); return n === '' || n === null || n === undefined ? null : Number(n); }

/** Les endroits permis pour un magasin : le magasin lui-même, les stations et les camions (le magasin test : la station et le camion de test). */
function magLieux_(mag) {
  var l = [{ code: mag, nom: MAG_LIEUX[mag], genre: 'magasin' }];
  var test = mag === MAG_TEST;
  stations_().filter(function (s) { return estVrai_(s.actif) && (test ? String(s.code) === STATION_FORMATION : String(s.code) !== STATION_FORMATION); })
    .forEach(function (s) { l.push({ code: String(s.code), nom: s.nom, genre: 'station' }); });
  camions_().filter(function (c) { return c.actif && (test ? c.code === CAM_TEST : c.code !== CAM_TEST); })
    .forEach(function (c) { l.push({ code: 'CAM:' + c.code, nom: c.nom, genre: 'camion' }); });
  return l;
}
function magDuLieu_(lieu) { return (lieu === STATION_FORMATION || lieu === 'CAM:' + CAM_TEST) ? MAG_TEST : 'CARREFOUR'; }

/** État calculé à partir des mouvements : quantité par endroit, valeur à l'unité (dernière facture), en route, panne. */
function magCalc_(mag) { return magCalcDe_(mag, magMouvements_()); }
function magCalcDe_(mag, tous) {
  var arts = magArticles_().filter(function (a) { return a.magasin === mag && a.actif !== 'non'; });
  var mvs = tous.filter(function (m) { return m.magasin === mag; });
  var par = {};
  arts.forEach(function (a) { par[a.id] = { a: a, qte: {}, valeur: null, devise: '', facture: false, en_route: [], panne: null, mvs: [] }; });
  var ajout = function (x, lieu, q) { if (!lieu) return; x.qte[lieu] = Math.round(((x.qte[lieu] || 0) + q) * 1000) / 1000; if (!x.qte[lieu]) delete x.qte[lieu]; };
  mvs.forEach(function (m) {
    var x = par[m.article]; if (!x) return;
    var q = Number(m.quantite) || 0;
    x.mvs.push(m);
    if (m.annule === 'oui') return;   // m1.51 : un mouvement annulé par la direction ne compte plus (il reste visible, barré)
    if (m.genre === 'entree' || m.genre === 'installation') ajout(x, m.vers, q);
    else if (m.genre === 'sortie' || m.genre === 'retour' || m.genre === 'deplacement') { ajout(x, m.de, -q); ajout(x, m.vers, q); }
    else if (m.genre === 'comptage') ajout(x, m.de || mag, q);
    else if (m.genre === 'rebut') ajout(x, m.de, -q);
    if ((m.genre === 'entree' || m.genre === 'installation') && m.valeur_unit !== '' && isFinite(Number(m.valeur_unit))) { x.valeur = Number(m.valeur_unit); x.devise = m.devise; x.facture = !!m.facture_id; x.source = m.valeur_source || ''; }
    if ((m.genre === 'sortie' || m.genre === 'deplacement') && m.statut === 'en_route') x.en_route.push(m);
    if (m.genre === 'panne') x.panne = m;
    if (m.genre === 'repare') x.panne = null;
  });
  return { arts: arts, par: par, mvs: mvs };
}
function magPourTel_(x) {
  var a = x.a, lieux = Object.keys(x.qte).filter(function (k) { return x.qte[k] > 0; });
  return { id: a.id, genre: a.genre, nom: a.nom, categorie: a.categorie, code_barre: a.code_barre, unite: a.unite || (a.genre === 'equipement' ? 'unité' : 'pièce'),
    serie: a.serie, fixe: a.fixe === 'oui', emplacement: a.emplacement, seuil: magNum_(a.seuil), photo_id: a.photo_id, note: a.note,
    qte: x.qte, lieu: a.genre === 'equipement' ? (lieux[0] || '') : '', valeur: x.valeur, devise: x.devise, facture: x.facture, valeur_source: x.source || '',
    en_route: x.en_route.map(function (m) { return { id: m.id, vers: m.vers, quantite: Number(m.quantite), le: m.le }; }),
    panne: x.panne ? { id: x.panne.id, le: x.panne.le, note: x.panne.note, par: x.panne.par, lieu: x.panne.de } : null };
}
function magMvPourTel_(m) { return { id: m.id, le: m.le, genre: m.genre, article: m.article, quantite: Number(m.quantite), de: m.de, vers: m.vers, valeur_unit: m.valeur_unit === '' ? null : Number(m.valeur_unit), devise: m.devise, facture_id: m.facture_id, photo_id: m.photo_id, par: m.par, note: m.note, statut: m.statut, recu_le: m.recu_le,
  annule: m.annule === 'oui', annule_le: m.annule_le, annule_par: m.annule_par, motif_annulation: m.motif_annulation, valeur_source: m.valeur_source, valeur_par: m.valeur_par }; }

function magInit_(app) {
  var mag = app.magasin, c = magCalc_(mag);
  return { version: MOBILE_VERSION, mode: 'magasin', magasin: { code: mag, nom: MAG_LIEUX[mag], test: mag === MAG_TEST }, lieux: magLieux_(mag),
    categories: MAG_CATEGORIES, devises: MAG_DEVISES, articles: c.arts.map(function (a) { return magPourTel_(c.par[a.id]); }),
    mouvements: c.mvs.slice(-60).reverse().map(magMvPourTel_), aujourdhui: msgJour_(0) };
}

function magPhoto_(dataUrl, mag, prefixe, max) {
  var m = String(dataUrl || '').match(/^data:image\/jpeg;base64,(.+)$/);
  if (!m) return null;
  var octets = Utilities.base64Decode(m[1]);
  if (octets.length > (max || 2500000)) throw new UserError('Photo trop lourde.');
  var d = msgJour_(0), nomF = mag + '_' + prefixe + '_' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss') + '.jpg';
  var f = phDossier_({ code: mag, nom: MAG_LIEUX[mag] }, d, 'MG', 'RRD – Magasin (app, privé)').createFile(Utilities.newBlob(octets, 'image/jpeg', nomF));
  f.setDescription('Magasin (application RRD) — ' + MAG_LIEUX[mag] + ' — ' + prefixe);
  return f.getId();
}
function magCid_(p) { var cid = String(p.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60); if (!cid) throw new UserError('Opération sans identifiant.'); return cid; }
function magNouvelId_(lignes, prefixe) {
  var max = 0; lignes.forEach(function (l) { var mm = String(l.id || '').match(new RegExp('^' + prefixe + '-(\\d+)$')); if (mm) max = Math.max(max, Number(mm[1])); });
  return prefixe + '-' + ('0000' + (max + 1)).slice(-5);
}
function magAjouterMv_(mag, mvs, o) {
  var sh = camFeuille_(MAG_MV_ONGLET, MAG_MV_ENTETES);
  o.id = magNouvelId_(mvs, mag === MAG_TEST ? 'MVT' : 'MV'); o.magasin = mag; o.le = o.le || maintenant_();
  sh.appendRow(MAG_MV_ENTETES.map(function (h) { return o[h] === undefined || o[h] === null ? '' : o[h]; }));
  mvs.push(o);
  return o;
}

/** Téléphone du magasin : action « magasin ». op = etat | article | mouvement | modifier | photo. */
function magasin_(app, p) {
  if (app.role !== 'magasin' || !app.magasin) throw new UserError('Réservé au téléphone du magasin.', 'FORBIDDEN');
  var mag = app.magasin, op = String(p.op || 'etat');
  if (op === 'etat') return magInit_(app);
  if (op === 'photo') return magVoirPhoto_(mag, p);
  var cid = magCid_(p), lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var arts = magArticles_(), mvs = magMouvements_();
    var deja = arts.filter(function (a) { return a.cid === cid; })[0] || mvs.filter(function (m) { return m.cid === cid; })[0];
    if (deja) { var e0 = magInit_(app); e0.deja = true; e0.fait = deja.id; return e0; }
    var lieux = magLieux_(mag), codesLieux = lieux.map(function (l) { return l.code; });
    var gps = { lat: magNum_(p.lat), lon: magNum_(p.lon) };
    var fait = '';
    if (op === 'article') {
      var genre = p.genre === 'equipement' ? 'equipement' : 'piece', nom = String(p.nom || '').trim().slice(0, 80);
      if (!nom) throw new UserError('Écrivez le nom de l\'article.');
      var code = String(p.code_barre || '').trim().slice(0, 80);
      if (code && arts.some(function (a) { return a.magasin === mag && a.actif !== 'non' && (a.code_barre.toUpperCase() === code.toUpperCase() || a.id === code.toUpperCase()); })) throw new UserError('Ce code est déjà sur un autre article. Scannez-le pour l\'ouvrir.');
      var lieu = String(p.lieu || mag).trim().toUpperCase();
      if (codesLieux.indexOf(lieu) < 0) throw new UserError('Endroit inconnu.');
      var q = genre === 'equipement' ? 1 : magNum_(p.quantite);
      if (q === null || q < 0) throw new UserError('Écrivez la quantité qui est là maintenant (0 si aucune).');
      var photo = magPhoto_(p.photo, mag, 'article');
      if (!photo) throw new UserError('La photo de l\'article est obligatoire.');
      var val = magNum_(p.valeur_unit), dev = MAG_DEVISES.indexOf(String(p.devise)) >= 0 ? String(p.devise) : 'HTG';
      var fact = val !== null ? magPhoto_(p.facture, mag, 'facture') : null;
      var id = magNouvelId_(arts.filter(function (a) { return a.magasin === mag; }), mag === MAG_TEST ? 'MT' : 'MG');
      var a = { id: id, magasin: mag, genre: genre, nom: nom, categorie: MAG_CATEGORIES.indexOf(String(p.categorie)) >= 0 ? String(p.categorie) : 'Autre', code_barre: code,
        unite: String(p.unite || '').trim().slice(0, 20), serie: String(p.serie || '').trim().slice(0, 60), fixe: (genre === 'equipement' && lieu !== mag && p.fixe) ? 'oui' : '',
        emplacement: String(p.emplacement || '').trim().slice(0, 40), seuil: genre === 'piece' && magNum_(p.seuil) !== null ? magNum_(p.seuil) : '', photo_id: photo,
        cree_le: maintenant_(), cree_par: app.id, cid: cid, note: String(p.note || '').trim().slice(0, 200), actif: 'oui' };
      camFeuille_(MAG_ART_ONGLET, MAG_ART_ENTETES).appendRow(MAG_ART_ENTETES.map(function (h) { return a[h] === undefined ? '' : a[h]; }));
      if (q > 0) magAjouterMv_(mag, mvs, { cid: cid + '-0', genre: lieu === mag ? 'entree' : 'installation', article: id, quantite: q, de: '', vers: lieu,
        valeur_unit: val === null ? '' : val, devise: val === null ? '' : dev, facture_id: fact || '', lat: gps.lat, lon: gps.lon, par: app.id,
        note: 'Enregistrement de l\'article (ce qui est là au départ)' + (val === null ? ' — valeur à trouver' : fact ? '' : ' — valeur sans facture'), statut: '' });
      journal_({ id: app.id, nom: app.nom }, 'magasin-article', id + ' ' + nom);
      fait = id;
    } else if (op === 'mouvement') {
      var g = String(p.genre || '');
      if (MAG_GENRES.indexOf(g) < 0 || g === 'installation') throw new UserError('Mouvement inconnu.');
      var art = arts.filter(function (x) { return x.id === String(p.article) && x.magasin === mag && x.actif !== 'non'; })[0];
      if (!art) throw new UserError('Article introuvable.');
      var c = magCalc_(mag), x = c.par[art.id], eq = art.genre === 'equipement';
      var ici = eq ? (Object.keys(x.qte).filter(function (k) { return x.qte[k] > 0; })[0] || '') : mag;
      var qm = eq ? 1 : magNum_(p.quantite), vers = String(p.vers || '').trim().toUpperCase(), de = String(p.de || '').trim().toUpperCase();
      var o = { cid: cid, genre: g, article: art.id, quantite: qm, de: '', vers: '', lat: gps.lat, lon: gps.lon, par: app.id, note: String(p.note || '').trim().slice(0, 200), statut: '' };
      if (g === 'comptage') {
        if (eq) throw new UserError('Le comptage sert aux pièces. Pour un équipement, scannez-le et choisissez « Déplacer » s\'il n\'est pas au bon endroit.');
        var compte = magNum_(p.compte); if (compte === null || compte < 0) throw new UserError('Écrivez combien il y en a sur l\'étagère.');
        var avant = x.qte[mag] || 0; o.de = mag; o.quantite = Math.round((compte - avant) * 1000) / 1000;
        o.note = 'Compté ' + compte + ' (le système disait ' + avant + ')' + (o.note ? ' — ' + o.note : '');
      } else if (g === 'panne' || g === 'repare') {
        if (!eq) throw new UserError('Une panne se signale sur un équipement.');
        if (g === 'panne' && !p.photo) throw new UserError('Prenez une photo de la panne.');
        if (g === 'repare' && !x.panne) throw new UserError('Cet équipement n\'est pas signalé en panne.');
        o.quantite = 0; o.de = ici;
        o.photo_id = magPhoto_(p.photo, mag, g) || '';
        if (!o.note) throw new UserError(g === 'panne' ? 'Décrivez la panne.' : 'Écrivez ce qui a été fait.');
      } else {
        if (qm === null || !(qm > 0)) throw new UserError('Écrivez la quantité.');
        if (g === 'entree') {
          if (eq && ici) throw new UserError('Cet équipement est déjà enregistré (' + ici + '). Pour le faire venir au magasin, choisissez « Retour ».');
          o.vers = mag;
          var v = magNum_(p.valeur_unit);
          if (v !== null) { o.valeur_unit = v; o.devise = MAG_DEVISES.indexOf(String(p.devise)) >= 0 ? String(p.devise) : 'HTG'; o.facture_id = magPhoto_(p.facture, mag, 'facture') || ''; }
          if (v === null) o.note = (o.note ? o.note + ' — ' : '') + 'valeur à trouver';
          else if (!o.facture_id) o.note = (o.note ? o.note + ' — ' : '') + 'valeur sans facture';
        } else if (g === 'sortie') {
          if (codesLieux.indexOf(vers) < 0 || vers === mag) throw new UserError('Choisissez la station ou le camion qui reçoit.');
          var dispo = x.qte[mag] || 0;
          if (qm > dispo) throw new UserError('Le magasin n\'en a que ' + dispo + ' selon les mouvements. Faites un comptage si l\'étagère dit autre chose.');
          o.de = mag; o.vers = vers; o.statut = 'en_route';
        } else if (g === 'retour') {
          var depuis = eq ? ici : de;
          if (!depuis || depuis === mag || codesLieux.indexOf(depuis) < 0) throw new UserError(eq ? 'Cet équipement est déjà au magasin.' : 'Choisissez d\'où vient la pièce.');
          if (!eq && qm > (x.qte[depuis] || 0)) throw new UserError('Selon les mouvements, ' + depuis + ' n\'en a que ' + (x.qte[depuis] || 0) + '.');
          o.de = depuis; o.vers = mag;
        } else if (g === 'deplacement') {
          if (!eq) throw new UserError('Pour une pièce, utilisez « Sortie » ou « Retour ».');
          if (!ici) throw new UserError('On ne sait pas encore où est cet équipement.');
          if (codesLieux.indexOf(vers) < 0 || vers === ici) throw new UserError('Choisissez le nouvel endroit.');
          o.de = ici; o.vers = vers; o.statut = vers === mag ? '' : 'en_route';
        } else if (g === 'rebut') {
          var dl = eq ? ici : mag;
          if (!dl || (x.qte[dl] || 0) < qm) throw new UserError('Quantité plus grande que ce qui est là.');
          if (!o.note) throw new UserError('Écrivez pourquoi il est mis au rebut.');
          o.de = dl; o.photo_id = magPhoto_(p.photo, mag, 'rebut') || '';
        }
      }
      if (!o.photo_id && p.photo && g !== 'panne' && g !== 'repare' && g !== 'rebut') o.photo_id = magPhoto_(p.photo, mag, g) || '';
      magAjouterMv_(mag, mvs, o);
      journal_({ id: app.id, nom: app.nom }, 'magasin-' + g, art.id + ' ' + o.quantite + ' ' + o.de + '→' + o.vers);
      fait = o.id;
    } else if (op === 'modifier') {
      fait = magModifierArticle_({ id: app.id, nom: app.nom }, mag, arts, p);
    } else throw new UserError('Opération inconnue.');
    var e = magInit_(app); e.fait = fait; return e;
  } finally { lock.releaseLock(); }
}

function magVoirPhoto_(mag, p) {
  var id = String(p.id || '');
  var ok = id && (magArticles_().some(function (a) { return (!mag || a.magasin === mag) && a.photo_id === id; }) ||
    magMouvements_().some(function (m) { return (!mag || m.magasin === mag) && (m.photo_id === id || m.facture_id === id); }));
  if (!ok) throw new UserError('Photo introuvable.');
  var f = DriveApp.getFileById(id);
  return { nom: f.getName(), photo: 'data:image/jpeg;base64,' + Utilities.base64Encode(f.getBlob().getBytes()) };
}

/** Station ou camion : « Équipement » (pendant l'essai : la station TST et le camion test seulement). op = liste | recu | panne. */
function magLieuApp_(app) {
  if (app.role === 'camion' && app.camion) return 'CAM:' + app.camion.code;
  return (!app.role && app.station) ? String(app.station.code) : '';
}
function magEquipOuvert_(lieu) { return MAG_EQUIP_PILOTE.indexOf(lieu) >= 0; }
function equipement_(app, p) {
  var lieu = magLieuApp_(app);
  if (!lieu || !magEquipOuvert_(lieu)) throw new UserError('L\'écran Équipement n\'est pas encore ouvert pour ce téléphone.', 'FORBIDDEN');
  var mag = magDuLieu_(lieu), op = String(p.op || 'liste');
  var liste = function () {
    var c = magCalc_(mag), noms = {}; magLieux_(mag).forEach(function (l) { noms[l.code] = l.nom; });
    var ici = c.arts.map(function (a) { return c.par[a.id]; }).filter(function (x) { return (x.qte[lieu] || 0) > 0; }).map(function (x) {
      var t = magPourTel_(x); t.ici = x.qte[lieu]; delete t.valeur; delete t.devise; delete t.facture; delete t.valeur_source; return t; });
    var arrive = []; c.arts.forEach(function (a) { c.par[a.id].en_route.forEach(function (m) { if (m.vers === lieu) arrive.push({ id: m.id, article: a.id, nom: a.nom, genre: a.genre, quantite: Number(m.quantite), le: m.le, de: noms[m.de] || m.de, photo_id: a.photo_id }); }); });
    return { lieu: lieu, magasin: MAG_LIEUX[mag], articles: ici, a_recevoir: arrive };
  };
  if (op === 'liste') return liste();
  if (op === 'photo') return magVoirPhoto_(mag, p);
  var cid = magCid_(p), lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var mvs = magMouvements_();
    if (mvs.some(function (m) { return m.cid === cid; })) { var l0 = liste(); l0.deja = true; return l0; }
    if (op === 'recu') {
      var m = mvs.filter(function (x) { return x.id === String(p.mouvement) && x.magasin === mag; })[0];
      if (!m || m.vers !== lieu || m.annule === 'oui') throw new UserError('Envoi introuvable pour ce téléphone (peut-être annulé par la direction).');
      if (m.statut !== 'en_route') { var l1 = liste(); l1.deja = true; return l1; }
      magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'statut', 'recu');
      magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'recu_le', maintenant_());
      magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'recu_par', app.id + ' [' + cid + ']');
      if (String(p.note || '').trim()) magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'note', (m.note ? m.note + ' — ' : '') + 'À la réception : ' + String(p.note).trim().slice(0, 200));
      journal_({ id: app.id, nom: app.nom }, 'magasin-recu', m.id + ' ' + m.article + ' → ' + lieu);
    } else if (op === 'panne') {
      var arts = magArticles_(), a = arts.filter(function (x) { return x.id === String(p.article) && x.magasin === mag; })[0];
      var c2 = magCalc_(mag);
      if (!a || a.genre !== 'equipement' || !((c2.par[a.id] || { qte: {} }).qte[lieu] > 0)) throw new UserError('Cet équipement n\'est pas noté à cet endroit.');
      var txt = String(p.note || '').trim().slice(0, 300);
      if (!txt) throw new UserError('Décrivez la panne.');
      var ph = magPhoto_(p.photo, mag, 'panne');
      if (!ph) throw new UserError('Prenez une photo de la panne.');
      magAjouterMv_(mag, mvs, { cid: cid, genre: 'panne', article: a.id, quantite: 0, de: lieu, vers: '', photo_id: ph, lat: magNum_(p.lat), lon: magNum_(p.lon), par: app.id, note: txt, statut: '' });
      journal_({ id: app.id, nom: app.nom }, 'magasin-panne', a.id + ' à ' + lieu);
    } else throw new UserError('Opération inconnue.');
    var l2 = liste(); l2.ok = true; return l2;
  } finally { lock.releaseLock(); }
}

/** Fiche d'un article : nom, catégorie, code, unité, série, emplacement, seuil, note, photo. Téléphone du magasin et direction. */
function magModifierArticle_(qui, mag, arts, p) {
  var am = arts.filter(function (x) { return x.id === String(p.article) && x.magasin === mag; })[0];
  if (!am) throw new UserError('Article introuvable.');
  var champs = { nom: 80, categorie: 40, code_barre: 80, unite: 20, serie: 60, emplacement: 40, seuil: 10, note: 300 }, ch = [];
  Object.keys(champs).forEach(function (k) {
    if (p[k] === undefined || p[k] === null) return;
    var v = String(p[k]).trim().slice(0, champs[k]);
    if (k === 'nom' && !v) throw new UserError('Le nom ne peut pas être vide.');
    if (k === 'categorie' && MAG_CATEGORIES.indexOf(v) < 0) v = 'Autre';
    if (k === 'code_barre' && v && arts.some(function (a) { return a.id !== am.id && a.magasin === mag && a.actif !== 'non' && (a.code_barre.toUpperCase() === v.toUpperCase() || a.id === v.toUpperCase()); })) throw new UserError('Ce code est déjà sur un autre article.');
    if (k === 'seuil' && v && magNum_(v) === null) throw new UserError('Le seuil doit être un nombre.');
    if (v !== am[k]) { magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, am._ligne, k, v); ch.push(k + ' : « ' + am[k] + ' » → « ' + v + ' »'); }
  });
  if (p.photo) { var np = magPhoto_(p.photo, mag, 'article'); if (np) { magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, am._ligne, 'photo_id', np); ch.push('photo'); } }
  if (ch.length) {
    magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, am._ligne, 'modifie_le', maintenant_());
    magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, am._ligne, 'modifie_par', qui.id);
    journal_(qui, 'magasin-modif', am.id + ' : ' + ch.join(' ; '));
  }
  return am.id;
}

/* m1.51 (propriétaire, 30/11/2026) : la direction peut corriger les fiches du magasin et annuler une entrée au besoin.
 * Rien n'est effacé : un mouvement annulé reste dans la feuille, marqué « annule = oui » avec qui, quand et pourquoi, et ne compte plus.
 * Un article retiré (actif = non) sort des listes ; ses mouvements restent. La comptabilité voit tout mais ne change rien. */
function magDirMag_(p) { var m = String(p.magasin || '').toUpperCase(); if (!MAG_LIEUX[m]) throw new UserError('Magasin inconnu.'); return m; }
function magDirModifier_(ctx, p) {
  var mag = magDirMag_(p), lock = LockService.getScriptLock(); lock.waitLock(25000);
  try { magModifierArticle_(ctx, mag, magArticles_(), p); } finally { lock.releaseLock(); }
  var r = magBureau_({ magasin: mag }); r.msg = 'Fiche enregistrée.'; return r;
}
function magDirAnnuler_(ctx, p) {
  var mag = magDirMag_(p), motif = String(p.motif || '').trim().slice(0, 300);
  if (!motif) throw new UserError('Écrivez pourquoi ce mouvement est annulé.');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var mvs = magMouvements_(), m = mvs.filter(function (x) { return x.id === String(p.mouvement) && x.magasin === mag; })[0];
    if (!m) throw new UserError('Mouvement introuvable.');
    if (m.annule === 'oui') { var r0 = magBureau_({ magasin: mag }); r0.msg = 'Ce mouvement était déjà annulé.'; return r0; }
    // Sans ce mouvement, aucun endroit ne doit se retrouver avec une quantité négative (ex. annuler un achat déjà sorti du magasin).
    m.annule = 'oui';
    var c = magCalcDe_(mag, mvs), x = c.par[m.article], neg = x ? Object.keys(x.qte).filter(function (k) { return x.qte[k] < 0; }) : [];
    m.annule = '';
    if (neg.length) {
      var noms = {}; magLieux_(mag).forEach(function (l) { noms[l.code] = l.nom; });
      throw new UserError('Impossible : sans ce mouvement, ' + neg.map(function (k) { return (noms[k] || k) + ' aurait ' + x.qte[k]; }).join(', ') + '. Annulez d\'abord les mouvements qui ont suivi (sorties, etc.).');
    }
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'annule', 'oui');
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'annule_le', maintenant_());
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'annule_par', ctx.id + ' (' + ctx.nom + ')');
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'motif_annulation', motif);
    journal_(ctx, 'magasin-annule', m.id + ' ' + m.genre + ' ' + m.article + ' : ' + motif);
  } finally { lock.releaseLock(); }
  var r = magBureau_({ magasin: mag }); r.msg = 'Mouvement ' + m.id + ' annulé.'; return r;
}
function magDirValeur_(ctx, p) {
  var mag = magDirMag_(p), v = magNum_(p.valeur_unit), dev = String(p.devise || ''), src = String(p.source || '').trim().slice(0, 200);
  if (v === null) throw new UserError('Écrivez la valeur à l\'unité (chiffres seulement).');
  if (MAG_DEVISES.indexOf(dev) < 0) throw new UserError('Choisissez la monnaie.');
  if (!src) throw new UserError('Écrivez d\'où vient cette valeur (ex. « facture Sodigaz n° 1234 du 12/11 »).');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var m = magMouvements_().filter(function (x) { return x.id === String(p.mouvement) && x.magasin === mag; })[0];
    if (!m || (m.genre !== 'entree' && m.genre !== 'installation')) throw new UserError('La valeur se met sur une entrée ou un enregistrement d\'équipement.');
    if (m.annule === 'oui') throw new UserError('Ce mouvement est annulé.');
    var avant = m.valeur_unit === '' ? 'vide' : m.valeur_unit + ' ' + m.devise;
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'valeur_unit', v);
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'devise', dev);
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'valeur_source', src);
    magMaj_(MAG_MV_ONGLET, MAG_MV_ENTETES, m._ligne, 'valeur_par', ctx.id + ' (' + ctx.nom + ') le ' + maintenant_());
    journal_(ctx, 'magasin-valeur', m.id + ' ' + m.article + ' : ' + avant + ' → ' + v + ' ' + dev + ' (' + src + ')');
  } finally { lock.releaseLock(); }
  var r = magBureau_({ magasin: mag }); r.msg = 'Valeur enregistrée.'; return r;
}
function magDirRetirer_(ctx, p) {
  var mag = magDirMag_(p), motif = String(p.motif || '').trim().slice(0, 200);
  if (!motif) throw new UserError('Écrivez pourquoi cet article est retiré.');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var a = magArticles_().filter(function (x) { return x.id === String(p.article) && x.magasin === mag && x.actif !== 'non'; })[0];
    if (!a) throw new UserError('Article introuvable.');
    var x = magCalc_(mag).par[a.id], reste = x ? Object.keys(x.qte).filter(function (k) { return x.qte[k] > 0; }) : [];
    if (reste.length && !p.forcer) throw new UserError('Cet article a encore ' + reste.map(function (k) { return x.qte[k] + ' à ' + k; }).join(', ') + '. Annulez ses mouvements, mettez-le au rebut, ou confirmez le retrait quand même.', 'CONFIRMER');
    magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, a._ligne, 'actif', 'non');
    magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, a._ligne, 'note', (a.note ? a.note + ' — ' : '') + 'Retiré le ' + maintenant_() + ' par ' + ctx.nom + ' : ' + motif);
    magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, a._ligne, 'modifie_le', maintenant_());
    magMaj_(MAG_ART_ONGLET, MAG_ART_ENTETES, a._ligne, 'modifie_par', ctx.id);
    journal_(ctx, 'magasin-retire', a.id + ' ' + a.nom + ' : ' + motif);
  } finally { lock.releaseLock(); }
  var r = magBureau_({ magasin: mag }); r.msg = 'Article ' + a.id + ' retiré des listes.'; return r;
}

/** Direction / comptabilité : vue du magasin (Carrefour ou test). La direction corrige avec les fonctions ci-dessus. */
function magBureau_(p) {
  var mag = MAG_LIEUX[String(p.magasin || '').toUpperCase()] ? String(p.magasin).toUpperCase() : 'CARREFOUR';
  var c = magCalc_(mag), lieux = magLieux_(mag), noms = {}; lieux.forEach(function (l) { noms[l.code] = l.nom; });
  var tot = {}; lieux.forEach(function (l) { tot[l.code] = { code: l.code, nom: l.nom, genre: l.genre, articles: 0, valeurs: {}, sans_valeur: 0 }; });
  var arts = c.arts.map(function (a) { return magPourTel_(c.par[a.id]); });
  arts.forEach(function (t) {
    Object.keys(t.qte).forEach(function (l) {
      var q = t.qte[l]; if (!(q > 0) || !tot[l]) return;
      tot[l].articles++;
      if (t.valeur === null) tot[l].sans_valeur++;
      else tot[l].valeurs[t.devise] = Math.round(((tot[l].valeurs[t.devise] || 0) + q * t.valeur) * 100) / 100;
    });
  });
  var enRoute = [], pannes = [];
  arts.forEach(function (t) {
    t.en_route.forEach(function (m) { enRoute.push({ id: m.id, article: t.id, nom: t.nom, quantite: m.quantite, vers: noms[m.vers] || m.vers, le: m.le }); });
    if (t.panne) pannes.push({ article: t.id, nom: t.nom, lieu: noms[t.panne.lieu] || t.panne.lieu, le: t.panne.le, note: t.panne.note });
  });
  return { magasin: { code: mag, nom: MAG_LIEUX[mag] }, magasins: Object.keys(MAG_LIEUX).map(function (k) { return { code: k, nom: MAG_LIEUX[k] }; }),
    lieux: lieux.map(function (l) { return tot[l.code]; }), articles: arts, en_route: enRoute, pannes: pannes,
    sans_valeur: arts.filter(function (t) { return t.valeur === null; }).map(function (t) { return { id: t.id, nom: t.nom }; }),
    sans_facture: arts.filter(function (t) { return t.valeur !== null && !t.facture && !t.valeur_source; }).map(function (t) { return { id: t.id, nom: t.nom }; }),
    bas: arts.filter(function (t) { return t.genre === 'piece' && t.seuil !== null && (t.qte[mag] || 0) <= t.seuil; }).map(function (t) { return { id: t.id, nom: t.nom, qte: t.qte[mag] || 0, seuil: t.seuil }; }),
    mouvements: c.mvs.slice(-300).reverse().map(function (m) { var o = magMvPourTel_(m); o.de_nom = noms[m.de] || m.de; o.vers_nom = noms[m.vers] || m.vers; return o; }), noms: noms,
    categories: MAG_CATEGORIES, devises: MAG_DEVISES };
}

/* ============================ Objectif du jour (m1.52, 30/11/2026) ============================
 * Décision du propriétaire (30/11/2026) : la station ne voit que l'objectif du jour et ce qui manque, jamais l'objectif du mois
 * (secret d'affaires). L'objectif du jour suit le rythme habituel de la station selon le jour de la semaine, il est plus exigeant
 * que l'objectif réel (« défi », 10 % par défaut) et varie de quelques gallons chaque jour, de façon fixe pour la station et la date
 * (même chiffre sur tous les appareils). Le téléphone ne reçoit que le chiffre du jour. La direction règle l'objectif réel du mois
 * et le défi dans le tableau de bord ; la comptabilité voit sans changer.
 */
var OBJ_ONGLET = 'Objectifs (réglages)';
var OBJ_ENTETES = ['station', 'mois', 'objectif_gal', 'defi_pct', 'source', 'modifie_le', 'modifie_par'];
var OBJ_DEFI_DEFAUT = 10, OBJ_ECART_MAX = 4;   // écart du jour : de -4 à +4 gallons
// Les objectifs eux-mêmes ne sont JAMAIS dans le code (dépôt public) : seulement dans l'onglet « Objectifs (réglages) » de la feuille privée.
function objLire_() { return magLire_(OBJ_ONGLET, OBJ_ENTETES); }
/** Réglage d'une station pour un mois ; sans ligne pour ce mois, le dernier mois réglé avant continue. */
function objReglage_(lignes, code, mois) {
  var l = lignes.filter(function (x) { return x.station === code && x.mois <= mois && Number(x.objectif_gal) > 0; })
    .sort(function (a, b) { return a.mois < b.mois ? -1 : a.mois > b.mois ? 1 : a._ligne - b._ligne; });
  var r = l[l.length - 1]; if (!r) return null;
  var d = Number(r.defi_pct); if (!isFinite(d) || d < 0) d = OBJ_DEFI_DEFAUT;
  return { objectif: Number(r.objectif_gal), defi: d, mois_regle: r.mois, source: r.source, modifie_le: r.modifie_le, modifie_par: r.modifie_par, reporte: r.mois !== mois };
}
function objJourSem_(d) { return new Date(d + 'T12:00:00Z').getUTCDay(); }
function objJoursDuMois_(mois) {
  var p = mois.split('-'), n = new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate(), l = [];
  for (var i = 1; i <= n; i++) l.push(mois + '-' + ('0' + i).slice(-2));
  return l;
}
/** Poids de chaque jour de la semaine d'après les rapports des 12 dernières semaines (adouci ; 1 sans assez d'historique). */
function objPoids_(rapports, date) {
  var lim = Utilities.formatDate(new Date(new Date(date + 'T12:00:00Z').getTime() - 84 * 864e5), 'UTC', 'yyyy-MM-dd'), parJour = {};
  rapports.forEach(function (r) {
    var d = iso(r.date_rapport); if (d < lim || d >= date) return;
    var g = num(r.closing_meter) - num(r.opening_meter); if (!(g >= 0) || g > 5000) return;
    parJour[d] = (parJour[d] || 0) + g;
  });
  var s = [0, 0, 0, 0, 0, 0, 0], n = [0, 0, 0, 0, 0, 0, 0], tot = 0, nb = 0;
  Object.keys(parJour).forEach(function (d) { var w = objJourSem_(d); s[w] += parJour[d]; n[w]++; tot += parJour[d]; nb++; });
  var moy = nb ? tot / nb : 0;
  return s.map(function (x, i) { if (n[i] < 2 || !(moy > 0)) return 1; var w = 0.5 + 0.5 * (x / n[i]) / moy; return Math.max(0.6, Math.min(1.4, w)); });
}
function objEcart_(code, d) {   // petit écart fixe pour la station et la date (de -4 à +4 gallons)
  var h = 2166136261, t = 'rrd|' + code + '|' + d;   // FNV-1a : bien mélangé, même résultat partout
  for (var i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h = (h ^ (h >>> 13)) >>> 0; h = Math.imul(h, 2246822507) >>> 0; h = (h ^ (h >>> 16)) >>> 0;
  return (h % (2 * OBJ_ECART_MAX + 1)) - OBJ_ECART_MAX;
}
/** Les objectifs du jour d'un mois (avec le défi) et la part de l'objectif réel attendue à une date. */
function objCalendrier_(code, mois, reg, poids) {
  var jours = objJoursDuMois_(mois), W = 0;
  jours.forEach(function (d) { W += poids[objJourSem_(d)]; });
  var base = reg.objectif * (1 + reg.defi / 100);
  return jours.map(function (d) {
    var w = poids[objJourSem_(d)];
    return { date: d, cible: Math.max(1, Math.round(base * w / W) + objEcart_(code, d)), part_reelle: reg.objectif * w / W };
  });
}
/** Gallons vendus aujourd'hui : rapports du jour, puis le dernier index du compteur des photos de l'heure. */
function objVendu_(code, date, rapports) {
  var duJour = rapports.filter(function (r) { return iso(r.date_rapport) === date; });
  var g = 0, dernier = null;
  duJour.forEach(function (r) { var x = num(r.closing_meter) - num(r.opening_meter); if (x > 0 && x < 5000) g += x; var c = num(r.closing_meter); if (dernier === null || c > dernier) dernier = c; });
  if (duJour.some(function (r) { return !String(r.periode || '') || String(r.periode) === 'PM'; })) return { vendu: Math.round(g), source: 'rapport' };
  if (dernier === null) {   // ouverture = fermeture du dernier rapport avant aujourd'hui
    var avant = rapports.filter(function (r) { return iso(r.date_rapport) < date; }).sort(function (a, b) { var da = iso(a.date_rapport), db = iso(b.date_rapport); return da !== db ? (da < db ? -1 : 1) : ORDRE_PERIODE[String(a.periode || '')] - ORDRE_PERIODE[String(b.periode || '')]; });
    if (avant.length) dernier = num(avant[avant.length - 1].closing_meter);
  }
  var lu = null, heure = '';
  phLire_(2500).forEach(function (p) {
    if (p.station !== code || p.date !== date || p.type !== 'COMPTEUR' || p.compteur === '') return;
    var c = Number(p.compteur); if (!isFinite(c)) return;
    if (lu === null || c > lu) { lu = c; heure = String(p.pris_le).slice(11, 16); }
  });
  if (lu !== null && dernier !== null && lu >= dernier && lu - dernier < 3000) return { vendu: Math.round(g + lu - dernier), source: 'compteur', heure: heure };
  return { vendu: Math.round(g), source: duJour.length ? 'rapport' : '' };
}
/** m1.54 : gallons des ventes de la caisse du jour (onglet « Ventes (pilote) »). Une vente signalée fausse par la station n'est pas comptée ;
 * pour TST, seulement les essais depuis la dernière saisie du code. Rend aussi les identifiants, pour que le téléphone ajoute ses ventes pas encore reçues. */
function objCaisse_(code, date) {
  var sh = ss_().getSheetByName(VENTE_ONGLET), out = { gal: 0, cids: [] };
  if (!sh || sh.getLastRow() < 2) return out;
  var n = sh.getLastRow(), from = Math.max(2, n - 4999), v = sh.getRange(from, 1, n - from + 1, 12).getValues(), faux = {};
  v.forEach(function (r) { if (String(r[7]) === 'erreur' && String(r[1]) === code) faux[String(r[8])] = true; });
  v.forEach(function (r) {
    if (String(r[7]) !== 'vente' || String(r[1]) !== code || faux[String(r[0])]) return;
    var d = r[2] instanceof Date ? Utilities.formatDate(r[2], TZ, 'yyyy-MM-dd') : String(r[2] || '').slice(0, 10);
    if (d !== date || tstAvant_(code, r[11])) return;
    var g = Number(r[4]); if (!(g > 0)) return;
    out.gal += g; out.cids.push(String(r[0]));
  });
  out.gal = Math.round(out.gal * 100) / 100;
  return out;
}
/** Vendu du jour : le plus grand des deux — compteur ou rapport, ou ventes de la caisse. */
function objVenduTout_(code, date, rapports) {
  var v = objVendu_(code, date, rapports), c = { gal: 0, cids: [] };
  try { c = objCaisse_(code, date); } catch (e) { console.error(e && e.stack || e); }
  var r = c.gal > v.vendu ? { vendu: Math.round(c.gal), source: 'caisse', heure: '' } : { vendu: v.vendu, source: v.source, heure: v.heure || '' };
  r.autre = v.vendu; r.autre_source = v.source; r.autre_heure = v.heure || ''; r.caisse = c.gal; r.cids = c.cids;
  return r;
}
/** Pour le téléphone de la station : seulement le chiffre du jour. */
function objPourStation_(code, date, rapports) {
  try {
    var mois = date.slice(0, 7), reg = objReglage_(objLire_(), code, mois);
    if (!reg) return null;
    var jour = objCalendrier_(code, mois, reg, objPoids_(rapports, date)).filter(function (x) { return x.date === date; })[0];
    var v = objVenduTout_(code, date, rapports);
    return { date: date, cible: jour.cible, vendu: v.vendu, manque: Math.max(0, jour.cible - v.vendu), source: v.source, heure: v.heure,
      autre: v.autre, autre_source: v.autre_source, autre_heure: v.autre_heure, caisse: v.caisse, cids: v.cids };
  } catch (e) { console.error(e && e.stack || e); return null; }
}

/** Direction / comptabilité : objectifs du mois, avancement, objectifs du jour envoyés. */
function objBureau_(p) {
  var auj = dateRapport(), mois = /^\d{4}-\d{2}$/.test(String(p.mois || '')) ? String(p.mois) : auj.slice(0, 7);
  var lignes = objLire_(), tous = rapportsEffectifs_().filter(function (r) { return !estAnnule(r); });
  var out = stations_().filter(function (s) { return estVrai_(s.actif); }).map(function (s) {
    var code = String(s.code), rs = tous.filter(function (r) { return String(r.station) === code; }), reg = objReglage_(lignes, code, mois);
    var o = { code: code, nom: s.nom, reglage: reg };
    if (!reg) return o;
    var ref = mois === auj.slice(0, 7) ? auj : (mois < auj.slice(0, 7) ? objJoursDuMois_(mois).slice(-1)[0] : mois + '-01');
    var cal = objCalendrier_(code, mois, reg, objPoids_(rs, ref)), vendus = 0;
    rs.forEach(function (r) { var d = iso(r.date_rapport); if (d.slice(0, 7) !== mois || d === auj) return; var x = num(r.closing_meter) - num(r.opening_meter); if (x > 0 && x < 5000) vendus += x; });
    var vj = mois === auj.slice(0, 7) ? objVenduTout_(code, auj, rs) : null;
    if (vj) vendus += vj.vendu;
    var attendu = 0; cal.forEach(function (x) { if (x.date < auj) attendu += x.part_reelle; });
    var j = cal.filter(function (x) { return x.date === auj; })[0];
    o.vendu_mois = Math.round(vendus); o.attendu_a_date = Math.round(attendu);
    o.aujourdhui = j && vj ? { cible: j.cible, vendu: vj.vendu, source: vj.source, heure: vj.heure || '' } : null;
    o.cibles = cal.map(function (x) { return { date: x.date, cible: x.cible }; });
    return o;
  });
  var jours = objJoursDuMois_(mois), ecoules = jours.filter(function (d) { return d < auj; }).length;
  return { mois: mois, aujourdhui: auj, jours: jours.length, jours_ecoules: ecoules, defi_defaut: OBJ_DEFI_DEFAUT, stations: out };
}
function objRegler_(ctx, p) {
  var code = String(p.station || '').trim().toUpperCase(), mois = String(p.mois || '');
  if (!stations_().some(function (s) { return String(s.code) === code; })) throw new UserError('Station inconnue.');
  if (!/^\d{4}-\d{2}$/.test(mois)) throw new UserError('Mois invalide.');
  var obj = magNum_(p.objectif_gal), defi = magNum_(p.defi_pct);
  if (obj === null || obj < 0 || obj > 100000) throw new UserError('Objectif en gallons illisible.');
  if (defi === null || defi < 0 || defi > 50) throw new UserError('Le défi doit être entre 0 et 50 %.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var l = objLire_().filter(function (x) { return x.station === code && x.mois === mois; })[0], src = 'Réglé par ' + ctx.nom + ' (tableau de bord)';
    if (l) {
      var avant = l.objectif_gal + ' gal, défi ' + l.defi_pct + ' %';
      magMaj_(OBJ_ONGLET, OBJ_ENTETES, l._ligne, 'objectif_gal', String(Math.round(obj)));
      magMaj_(OBJ_ONGLET, OBJ_ENTETES, l._ligne, 'defi_pct', String(defi));
      magMaj_(OBJ_ONGLET, OBJ_ENTETES, l._ligne, 'source', src + ' ; avant : ' + avant);
      magMaj_(OBJ_ONGLET, OBJ_ENTETES, l._ligne, 'modifie_le', maintenant_());
      magMaj_(OBJ_ONGLET, OBJ_ENTETES, l._ligne, 'modifie_par', ctx.id);
    } else camFeuille_(OBJ_ONGLET, OBJ_ENTETES).appendRow([code, mois, String(Math.round(obj)), String(defi), src, maintenant_(), ctx.id]);
    journal_(ctx, 'objectif', code + ' ' + mois + ' : ' + Math.round(obj) + ' gal, défi ' + defi + ' %');
  } finally { lock.releaseLock(); }
  var r = objBureau_({ mois: mois }); r.msg = 'Objectif enregistré.'; return r;
}
