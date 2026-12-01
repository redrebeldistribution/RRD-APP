/* Adresse du serveur (déploiement « Application Web » du script « RRD – Rapport de fermeture »).
   Se termine par /exec. Peut aussi être changée sur le téléphone : Paramètres avancés, à l'enregistrement. */
window.RRD_CONFIG = { API_URL: 'https://script.google.com/macros/s/AKfycbzoU3mNR2w0l9VgB9qCRVARPc8DivIqbNUhisGzo9SnOpXW93_nCEitGHewdgwikQb6/exec' ,
  FIREBASE_KEY: 'AIzaSyAI4fub0Gf_qx_gtcMNF9MeX9eAvL3Myks',   // clé publique du projet Firebase (la même que dans l'application Android) ; elle n'ouvre rien sans les règles de la base
  /* Réseaux de stations (m1.58, 01/12/2026) : à l'enregistrement, le téléphone essaie ces serveurs ; celui qui connaît le code devient le sien.
     Kado sera ajouté ici quand son serveur (compte Kado) sera publié. */
  RESEAUX: [
    { id: 'RRD', url: 'https://script.google.com/macros/s/AKfycbzoU3mNR2w0l9VgB9qCRVARPc8DivIqbNUhisGzo9SnOpXW93_nCEitGHewdgwikQb6/exec' }
  ],
  TRANSFERTS_URL: 'https://script.google.com/macros/s/AKfycbxQJsKJU5BYSmCJ8tMYKjljZP4VxNKPSzAWPWjB15Z5VVORWCOU91S7PiJLNIh9jrUH/exec'   // serveur des transferts (Apps Script)
};
