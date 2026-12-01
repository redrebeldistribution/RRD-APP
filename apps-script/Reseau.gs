/**
 * Réseaux de stations (m1.58, propriétaire 01/12/2026) : « avoir d'autres réseaux de propane dans l'application, par exemple Kado,
 * sans créer une nouvelle application ».
 *
 * Le même code sert chaque réseau, mais chaque réseau a SON projet Apps Script (sur son propre compte Google) et SA feuille privée.
 * La propriété du script RESEAU dit lequel (vide = RRD). Un réseau ne lit et n'écrit jamais les fichiers d'un autre :
 * tout ce qui touche un fichier RRD hors de la feuille privée (Activity Log, transferts, VRAC, Challenge, synchro DSR, courriels P1,
 * résumé par le projet des transferts) ne marche que lorsque liens_rrd est vrai.
 *
 * Le téléphone essaie les serveurs des réseaux l'un après l'autre à l'enregistrement : le serveur qui connaît le code répond,
 * les autres disent « code inconnu ». Le téléphone garde ensuite l'adresse de son réseau.
 */
var RESEAUX_ = {
  RRD: {
    id: 'RRD', nom: 'Red Rebel Distribution', court: 'RRD',
    liens_rrd: true,    // Activity Log, transferts, VRAC, Challenge, synchro DSR, P1 par courriel
    chat: true,         // chat (base Firebase de RRD)
    transferts: true,   // écran des transferts (serveur des transferts de RRD)
    rappels: true,      // rappels automatiques en créole (textes approuvés pour RRD)
    benef: ['Haiti Propane', 'SODIGAZ', 'Compte Red Rebel', 'Autre'],
    benef_libre: false   // bordereau : « Dépôt fait pour » choisi dans la liste
  },
  KADO: {
    id: 'KADO', nom: 'Kado', court: 'Kado',
    liens_rrd: false, chat: false, transferts: false,
    rappels: false,     // aucun texte créole n'est envoyé aux stations Kado sans accord du propriétaire
    /* Propriétaire (01/12/2026) : l'argent de Kado passe surtout par les transferts ; la station écrit elle-même pour qui et où le dépôt est fait.
     * benef ne sert que de suggestions sous la case. */
    benef: ['Transferts'], benef_libre: true,
    stations: [['GON1', 'Kado Gonaïbo'], ['GON2', 'Kado Détours Laborde'], ['GON3', 'Kado Route Datte']]
  }
};

var RESEAU_MEMO_ = null;
function reseau_() {
  if (RESEAU_MEMO_) return RESEAU_MEMO_;
  var id = '';
  try { id = String(PropertiesService.getScriptProperties().getProperty('RESEAU') || '').trim().toUpperCase(); } catch (e) { }
  RESEAU_MEMO_ = RESEAUX_[id] || RESEAUX_.RRD;
  return RESEAU_MEMO_;
}
function liensRrd_() { return !!reseau_().liens_rrd; }

/** Ce que le téléphone a besoin de savoir de son réseau (nom affiché, écrans à montrer). */
function reseauPublic_() {
  var r = reseau_();
  return { id: r.id, nom: r.nom, court: r.court, chat: r.chat ? 1 : 0, transferts: r.transferts ? 1 : 0, benef_libre: r.benef_libre ? 1 : 0 };
}

/** « RRD – Photos horaires (app, privé) » devient « Kado – Photos horaires (app, privé) » sur le serveur de Kado. */
function nomReseau_(nom) { return String(nom).replace(/^RRD – /, reseau_().court + ' – '); }

/** Kado (ou un autre réseau) : à lancer une fois dans son propre projet, après avoir mis RESEAU et PRIVATE_SHEET_ID. */
function installerReseau() {
  var r = reseau_();
  if (r.id === 'RRD') return 'Ce projet est celui de RRD (propriété RESEAU vide ou RRD) : rien à faire ici.';
  setup();
  installerMobile();
  return 'Réseau ' + r.nom + ' prêt : stations ' + (r.stations || []).map(function (s) { return s[0]; }).join(', ') +
    '. Ajouter les prix (onglet Prix) et les codes des téléphones (onglet Appareils).';
}
