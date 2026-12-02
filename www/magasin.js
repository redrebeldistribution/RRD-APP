/* ======================= Magasin : pièces et équipements (application 1.43.0, serveur m1.50, 30/11/2026) =======================
 * Décision du propriétaire : un seul magasin à Carrefour pour les pièces et l'équipement qui bougent ; l'équipement fixe reste à
 * chaque station. Chaque article a une étiquette (QR de l'application, ou le code-barres / l'étiquette déjà collée), une photo et
 * un endroit. Tout mouvement est un scan. Le stock et l'endroit sont calculés par le bureau à partir des mouvements.
 * La valeur vient de la facture : sans valeur, l'article est signalé « valeur à trouver », jamais deviné.
 * Essai : code MAG-0001 (Magasin test), relié seulement à la station TST et au camion test. Le magasin a besoin d'internet pour enregistrer.
 * Aussi ici : l'écran « Équipement » d'une station ou d'un camion (recevoir une pièce, signaler une panne). */
var MG = { d: null, f: null, scan: false, scanTimer: null, ph: {}, q: '', cat: '', envoi: false, retour: null };
var MG_NOMS = { entree: '📥 Entrée (achat)', sortie: '📤 Sortie', retour: '↩️ Retour au magasin', deplacement: '🔁 Déplacer', installation: '🏪 Installé', comptage: '🔢 Comptage', panne: '⚠️ Panne', repare: '🛠️ Réparé', rebut: '🗑️ Mis au rebut' };

function mgCid() { return 'G' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function mgMag() { return (MG.d && MG.d.magasin) || CFG.get('magasin', {}) || {}; }
function mgLieuNom(code) {
  if (!code) return '—';
  var l = ((MG.d && MG.d.lieux) || []).filter(function (x) { return x.code === code; })[0];
  return l ? l.nom : code;
}
function mgArt(id) { return ((MG.d && MG.d.articles) || []).filter(function (a) { return a.id === id; })[0] || null; }
function mgQteMag(a) { return Number((a.qte || {})[mgMag().code] || 0); }
function mgUnite(a, q) { var u = a.unite || (a.genre === 'equipement' ? 'unité' : 'pièce'); return q === 1 || q === -1 ? u : u.replace(/^(pièce|unité)$/, '$1s'); }
function mgVal(v, dev) { return v === null || v === undefined ? '' : fmt(v) + ' ' + esc(dev || ''); }

function demarrerMagasin() { MG.d = CFG.get('magInit', null); mgAccueil(); mgActualiser(); }
function mgActualiser(manuel) {
  if (CFG.get('role', '') !== 'magasin' || !CFG.get('jeton', '')) return Promise.resolve();
  majNet('…');
  return api('init').then(function (d) {
    majNet('● en ligne');
    if (d.mode !== 'magasin') return;
    MG.d = d; CFG.set('magInit', d); CFG.set('magasin', d.magasin);
    if (S.ecran === 'magasin') mgAccueil(manuel ? 'À jour.' : '');
  }).catch(function (e) {
    majNet(e && e.reseau ? '○ hors ligne' : '● en ligne');
    if (e && (e.code === 'NON_ENREGISTRE' || e.code === 'DESACTIVE')) { CFG.set('jeton', ''); CFG.set('role', ''); return ecranEnregistrer(e.erreur); }
    if (manuel && S.ecran === 'magasin') mgAccueil('', e && e.reseau ? 'Pas de connexion. Le magasin a besoin d\'internet pour voir et enregistrer.' : (e && e.erreur) || 'Erreur.');
  });
}
/* Envoi d'une opération au bureau ; la réponse est l'état complet du magasin. */
function mgEnvoyer(payload, bouton, suite) {
  if (MG.envoi) return;
  var b = bouton ? $(bouton) : null, txt = b ? b.textContent : '';
  MG.envoi = true; if (b) { b.disabled = true; b.textContent = 'Envoi…'; }
  payload.cid = payload.cid || (MG.f && MG.f.cid) || mgCid();
  if (MG.f) MG.f.cid = payload.cid;   // même opération renvoyée après une coupure : le bureau ne la compte qu'une fois
  mgPosition().then(function (g) { if (g) { payload.lat = g.lat; payload.lon = g.lon; } return api('magasin', { payload: payload }); }).then(function (d) {
    MG.envoi = false; MG.d = d; CFG.set('magInit', d); majNet('● en ligne');
    MG.f = null; suite(d);
  }).catch(function (e) {
    MG.envoi = false; if (b) { b.disabled = false; b.textContent = txt; }
    alerte(e && e.reseau ? 'Pas de connexion. Rien n\'est enregistré : réessayez quand il y a du signal (le formulaire reste rempli).' : (e && e.erreur) || 'Erreur.');
  });
}
function mgPosition() {   // facultative au magasin : on la prend si le téléphone la donne vite
  var G = NAT.Geolocation; if (!G || WEB) return Promise.resolve(null);
  return Promise.race([G.checkPermissions().then(function (p) { if (p.location !== 'granted' && p.coarseLocation !== 'granted') return null; return G.getCurrentPosition({ enableHighAccuracy: true, timeout: 8000, maximumAge: 120000 }); })
    .then(function (pos) { return pos && pos.coords ? { lat: pos.coords.latitude, lon: pos.coords.longitude } : null; }).catch(function () { return null; }),
  new Promise(function (res) { setTimeout(function () { res(null); }, 9000); })]);
}

/* ---------- Accueil ---------- */
function mgAccueil(msg, err) {
  if (CFG.get('role', '') !== 'magasin') return;
  MG.f = null;
  var d = MG.d || {}, m = mgMag(), arts = d.articles || [];
  var h = '<h1>📦 ' + esc(m.nom || 'Magasin') + '</h1><div class="sub">' + (m.test ? '<b>Magasin de test</b> : relié seulement à la station de test et au camion test. ' : '') + 'Chaque mouvement se fait en scannant l\'étiquette.</div>';
  if (err) h += '<div class="err">' + esc(err) + '</div>';
  if (msg) h += '<div class="okb">' + esc(msg) + '</div>';
  if (!d.articles) h += '<div class="note">Liste du magasin pas encore reçue. Il faut internet.</div>';
  h += '<button class="bigbtn" onclick="mgScanner()">🔳 Scanner une étiquette</button>' +
    '<button class="bigbtn sec" onclick="mgNouveau()">➕ Nouvel article</button>' +
    '<div style="display:flex;gap:8px"><button class="sec" style="flex:1" onclick="mgListe()">📋 Stock</button><button class="sec" style="flex:1" onclick="mgLieux()">🏪 Stations et camions</button></div>' +
    '<div style="display:flex;gap:8px;margin-top:8px"><button class="sec" style="flex:1" onclick="mgEtiquettes()">🏷️ Étiquettes</button><button class="sec" style="flex:1" onclick="mgChercher()">🔎 Chercher</button></div>';
  var route = [], pannes = [], bas = [], sansV = [];
  arts.forEach(function (a) {
    (a.en_route || []).forEach(function (r) { route.push({ a: a, r: r }); });
    if (a.panne) pannes.push(a);
    if (a.genre === 'piece' && a.seuil !== null && a.seuil !== undefined && mgQteMag(a) <= a.seuil) bas.push(a);
    if (a.valeur === null || a.valeur === undefined) sansV.push(a);
  });
  if (route.length) h += '<h2>📦 En route (' + route.length + ')</h2><div class="mut">La station ou le camion confirme quand il reçoit.</div>' + route.map(function (x) {
    return '<div class="card" onclick="mgArticle(\'' + esc(x.a.id) + '\')" style="cursor:pointer"><b>' + esc(x.a.nom) + '</b><div class="mut">' + fmt(x.r.quantite) + ' ' + esc(mgUnite(x.a, x.r.quantite)) + ' → ' + esc(mgLieuNom(x.r.vers)) + ' · parti le ' + esc(dfr(String(x.r.le).slice(0, 10)).slice(0, 5)) + '</div></div>'; }).join('');
  if (pannes.length) h += '<h2>⚠️ En panne (' + pannes.length + ')</h2>' + pannes.map(function (a) {
    return '<div class="card" onclick="mgArticle(\'' + esc(a.id) + '\')" style="cursor:pointer"><b>' + esc(a.nom) + '</b><div class="mut">' + esc(mgLieuNom(a.panne.lieu)) + ' · ' + esc(a.panne.note || '') + '</div></div>'; }).join('');
  if (bas.length) h += '<div class="wait">📉 Stock bas : ' + bas.map(function (a) { return esc(a.nom) + ' (' + fmt(mgQteMag(a)) + ')'; }).join(', ') + '</div>';
  if (sansV.length) h += '<div class="note">💲 ' + sansV.length + ' article(s) sans valeur : la valeur se met avec la facture (bouton Entrée), ou le bureau la trouve.</div>';
  var mv = (d.mouvements || []).slice(0, 12);
  if (mv.length) h += '<h2>Derniers mouvements</h2>' + mv.map(mgMvLigne).join('');
  h += '<p class="mut center" style="margin-top:24px">Version ' + VERSION_APP + ' (build ' + (window.RRD_BUILD || 0) + ') · <a href="#" onclick="changerCode();return false">Changer de code</a></p>';
  view(h, '<button class="sec" onclick="mgActualiser(true)">🔄 Actualiser</button>', 'magasin');
}
function mgMvLigne(m) {
  var a = mgArt(m.article) || { nom: m.article, genre: 'piece' }, q = Number(m.quantite) || 0, t = '';
  if (m.genre === 'comptage') t = (q > 0 ? '+' : '') + fmt(q) + ' · ' + esc(m.note || '');
  else if (m.genre === 'panne' || m.genre === 'repare') t = esc(mgLieuNom(m.de)) + ' · ' + esc(m.note || '');
  else t = fmt(q) + ' ' + esc(mgUnite(a, q)) + (m.de ? ' · de ' + esc(mgLieuNom(m.de)) : '') + (m.vers ? ' → ' + esc(mgLieuNom(m.vers)) : '') +
    (m.genre === 'entree' ? (m.valeur_unit === null ? ' · <span style="color:var(--warn)">valeur à trouver</span>' : ' · ' + mgVal(m.valeur_unit, m.devise) + ' l\'unité' + (m.facture_id ? ' · facture ✓' : ' · <span style="color:var(--warn)">sans facture</span>')) : '') +
    (m.annule ? '' : m.statut === 'en_route' ? ' · <span style="color:var(--warn)">en route</span>' : m.statut === 'recu' ? ' · <span style="color:var(--ok)">reçu ✓</span>' : '');
  if (m.annule) t = '<s>' + t + '</s><div style="color:var(--bad)">Annulé par la direction' + (m.motif_annulation ? ' : ' + esc(m.motif_annulation) : '') + '</div>';
  else if (m.valeur_source) t += '<div class="mut">Valeur mise par le bureau : ' + esc(m.valeur_source) + '</div>';
  return '<div class="card" onclick="mgArticle(\'' + esc(m.article) + '\')" style="cursor:pointer' + (m.annule ? ';opacity:.6' : '') + '"><div class="row"><div><b>' + esc(a.nom) + '</b><div class="mut">' + esc(String(m.le).slice(8, 10) + '/' + String(m.le).slice(5, 7) + ' ' + String(m.le).slice(11, 16)) + ' · ' + (MG_NOMS[m.genre] || esc(m.genre)) + '</div><div>' + t + '</div></div></div></div>';
}

/* ---------- Scanner ---------- */
function mgScanPossible() { return !WEB && !!NAT.BarcodeScanner; }
function mgScanner(suite) {
  suite = suite || mgCodeLu;
  if (!mgScanPossible()) return mgTaper(suite);
  var P = NAT;
  P.BarcodeScanner.isSupported().then(function (x) { if (!x.supported) throw 'Ce téléphone n\'a pas de caméra utilisable.'; return P.BarcodeScanner.checkPermissions(); })
    .then(function (pm) { return pm.camera === 'granted' ? pm : P.BarcodeScanner.requestPermissions(); })
    .then(function (pm) {
      if (pm.camera !== 'granted') throw 'Permission de la caméra refusée.';
      return P.BarcodeScanner.removeAllListeners().catch(function () { }).then(function () {
        return P.BarcodeScanner.addListener('barcodesScanned', function (ev) {
          var b = ev && ev.barcodes && ev.barcodes[0]; if (!b || !MG.scan) return;
          var lu = String(b.rawValue || b.displayValue || '').trim();
          mgScanFin(); if (lu) suite(lu);
        });
      });
    }).then(function () {
      MG.scan = true; document.body.classList.add('scan'); document.documentElement.classList.add('scan');
      var bar = document.createElement('div'); bar.id = 'scanBar'; bar.innerHTML = 'Montrez l\'étiquette ou le code-barres à la caméra<br><button class="sec" style="margin-top:10px" onclick="mgScanFin()">Arrêter</button> <button class="sec" style="margin-top:10px" id="mgTap">Taper le code</button>';
      $('app').appendChild(bar);
      $('mgTap').onclick = function () { mgScanFin(); mgTaper(suite); };
      MG.scanTimer = setTimeout(function () { if (MG.scan) { mgScanFin(); toast('Aucun code lu.'); } }, 45000);
      return P.BarcodeScanner.startScan({});
    }).catch(function (e) { mgScanFin(); alerte('Lecture du code : ' + (typeof ttErr === 'function' ? ttErr(e) : String(e))); });
}
function mgScanFin() {
  MG.scan = false; clearTimeout(MG.scanTimer); document.body.classList.remove('scan'); document.documentElement.classList.remove('scan');
  var b = $('scanBar'); if (b && b.parentNode) b.parentNode.removeChild(b);
  try { NAT.BarcodeScanner && NAT.BarcodeScanner.stopScan().catch(function () { }); } catch (e) { }
}
function mgTaper(suite) { var v = window.prompt('Code écrit sur l\'étiquette (ex. ' + (mgMag().test ? 'MT' : 'MG') + '-00001) ou chiffres du code-barres'); if (v && v.trim()) (suite || mgCodeLu)(v.trim()); }
function mgTrouver(code) {
  var c = String(code || '').trim().toUpperCase(); if (!c) return null;
  return ((MG.d && MG.d.articles) || []).filter(function (a) { return a.id === c || (a.code_barre && String(a.code_barre).toUpperCase() === c); })[0] || null;
}
function mgCodeLu(code) {
  var a = mgTrouver(code);
  if (a) return mgArticle(a.id);
  var h = '<h1>Code inconnu</h1><div class="note">Aucun article de ce magasin n\'a le code <b>' + esc(code) + '</b>.</div>' +
    '<button class="bigbtn" onclick="mgNouveau(' + esc(JSON.stringify(code)).replace(/"/g, '&quot;') + ')">➕ Nouvel article avec ce code</button>' +
    '<button class="bigbtn sec" onclick="mgAttacher(' + esc(JSON.stringify(code)).replace(/"/g, '&quot;') + ')">🔗 Mettre ce code sur un article déjà enregistré</button>';
  view(h, '<button class="sec" onclick="mgAccueil()">Retour</button>', 'magCode');
}
function mgAttacher(code) {
  MG.q = ''; mgListe(function (id) {
    var a = mgArt(id); if (!a) return;
    if (a.code_barre && !confirm(a.nom + ' a déjà le code ' + a.code_barre + '. Le remplacer par ' + code + ' ?')) return;
    MG.f = { cid: mgCid() };
    mgEnvoyer({ op: 'modifier', article: id, code_barre: code }, null, function () { mgArticle(id, 'Code ' + code + ' mis sur cet article.'); });
  }, 'Choisissez l\'article qui porte le code ' + code);
}

/* ---------- Photos ---------- */
function mgPhotoPrendre(champ, gal) { MG.photoChamp = champ; prendrePhoto(gal ? 'mgGalInput' : 'mgInput', function (url) { mgReduire(url, champ); }, gal ? 'PHOTOS' : ''); }
function mgFichier(input) { var f = input.files && input.files[0]; if (f) mgReduire(URL.createObjectURL(f), MG.photoChamp); input.value = ''; }
function mgReduire(url, champ) {
  var img = new Image();
  img.onload = function () {
    var k = Math.min(1, 1280 / Math.max(img.width, img.height)), cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); if (/^blob:/.test(url)) URL.revokeObjectURL(url);
    if (!MG.f) return;
    MG.f[champ] = cv.toDataURL('image/jpeg', 0.7);
    var v = $('mgv_' + champ); if (v) { v.src = MG.f[champ]; v.classList.remove('hidden'); }
    var t = $('mgt_' + champ); if (t) t.textContent = 'Reprendre la photo';
  };
  img.onerror = function () { alerte('Photo illisible. Réessayez.'); };
  img.src = url;
}
function mgPhotoBloc(champ, titre, oblig, gal) {
  var v = MG.f && MG.f[champ];
  return '<label>' + esc(titre) + (oblig ? ' — obligatoire' : ' (facultatif)') + '</label><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="sec" type="button" id="mgt_' + champ + '" onclick="mgGarder();mgPhotoPrendre(\'' + champ + '\')">' + (v ? 'Reprendre la photo' : '📷 Prendre la photo') + '</button>' +
    (gal ? '<button class="sec" type="button" onclick="mgGarder();mgPhotoPrendre(\'' + champ + '\',1)">🖼️ Galerie</button>' : '') + '</div>' +
    '<img id="mgv_' + champ + '" class="' + (v ? '' : 'hidden') + '" src="' + (v || '') + '" style="max-width:100%;max-height:220px;margin-top:8px;border-radius:8px">';
}
/* Photo d'un article ou d'un mouvement, gardée en mémoire après le premier chargement. */
function mgVoirPhoto(id, cible, action) {
  var el = $(cible); if (!id || !el) return;
  if (MG.ph[id]) { el.src = MG.ph[id]; el.classList.remove('hidden'); return; }
  var appel = action === 'dir' ? call('magasinPhoto', { id: id }) : api(action || 'magasin', { payload: { op: 'photo', id: id } });
  appel.then(function (d) { MG.ph[id] = d.photo; var e2 = $(cible); if (e2) { e2.src = d.photo; e2.classList.remove('hidden'); } }).catch(function () { var e2 = $(cible + '_m'); if (e2) e2.textContent = 'Photo pas chargée (connexion).'; });
}

/* ---------- Formulaires ---------- */
function mgGarder() {   // garde ce qui est tapé avant de partir à l'appareil photo (l'écran peut être redessiné)
  if (!MG.f) return;
  [].slice.call(document.querySelectorAll('[data-mg]')).forEach(function (x) { MG.f[x.getAttribute('data-mg')] = x.type === 'checkbox' ? x.checked : x.value; });
}
function mgChamp(k, titre, type, extra) {
  var v = MG.f && MG.f[k] !== undefined && MG.f[k] !== null ? MG.f[k] : '';
  return '<label>' + titre + '</label><input data-mg="' + k + '" id="mg_' + k + '" ' + (type === 'num' ? 'inputmode="decimal"' : 'autocomplete="off"') + ' value="' + esc(String(v)) + '"' + (extra || '') + '>';
}
function mgChoix(k, titre, opts, onch) {
  var v = MG.f && MG.f[k] !== undefined ? MG.f[k] : '';
  return '<label>' + titre + '</label><select data-mg="' + k + '" id="mg_' + k + '"' + (onch ? ' onchange="' + onch + '"' : '') + '>' + opts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(v) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
}
function mgDevises() { return ((MG.d && MG.d.devises) || ['HTG', 'USD']).map(function (x) { return [x, x]; }); }
function mgLieuxOpts(filtre) { return ((MG.d && MG.d.lieux) || []).filter(filtre || function () { return true; }).map(function (l) { return [l.code, (l.genre === 'magasin' ? '📦 ' : l.genre === 'camion' ? '🚚 ' : '🏪 ') + l.nom]; }); }
function mgNum(v) { var s = String(v === undefined || v === null ? '' : v).replace(/[\s  ]/g, '').replace(',', '.'); if (s === '') return null; var n = Number(s); return isFinite(n) ? n : NaN; }

function mgNouveau(code, lieu) {
  if (!MG.d) return alerte('Il faut internet une première fois pour recevoir la liste du magasin.');
  var m = mgMag();
  if (!MG.f || MG.f.ecran !== 'nouveau') MG.f = { ecran: 'nouveau', cid: mgCid(), genre: lieu && lieu !== m.code ? 'equipement' : 'piece', code_barre: code || '', lieu: lieu || m.code, devise: 'HTG', fixe: !!(lieu && lieu !== m.code), categorie: 'Autre' };
  var f = MG.f, eq = f.genre === 'equipement';
  var h = '<h1>➕ Nouvel article</h1><div class="sub">La photo est obligatoire. La valeur se met seulement si vous avez la facture ou le prix sûr ; sinon laissez vide, le bureau la trouvera.</div>' +
    mgChoix('genre', 'Genre', [['piece', 'Pièce (on compte la quantité)'], ['equipement', 'Équipement (une unité, n° de série)']], 'mgGarder();mgNouveau()') +
    mgChamp('nom', 'Nom (ex. « Régulateur 2 étages 20 lb », « Générateur Honda 7 kW »)') +
    mgChoix('categorie', 'Catégorie', ((MG.d && MG.d.categories) || ['Autre']).map(function (c) { return [c, c]; })) +
    '<label>Code de l\'étiquette ou code-barres</label><div style="display:flex;gap:8px"><input data-mg="code_barre" id="mg_code_barre" autocomplete="off" value="' + esc(f.code_barre || '') + '" placeholder="vide = l\'application donne un numéro" style="flex:1">' +
    (mgScanPossible() ? '<button class="sec" type="button" style="flex:none" onclick="mgGarder();mgScanner(function(c){MG.f.code_barre=c;mgNouveau()})">🔳</button>' : '') + '</div>' +
    (eq ? mgChamp('serie', 'Numéro de série (s\'il y en a un)') +
      mgChoix('lieu', 'Où il est maintenant', mgLieuxOpts(), 'mgGarder();mgNouveau()') +
      (f.lieu !== m.code ? '<label style="display:flex;gap:10px;align-items:center;font-weight:400;color:inherit;margin-top:10px"><input type="checkbox" data-mg="fixe" ' + (f.fixe ? 'checked' : '') + ' style="width:22px;height:22px;margin:0;flex:none">Installé à cet endroit (équipement fixe de la station)</label>' : '')
      : mgChamp('quantite', 'Combien il y en a au magasin maintenant', 'num') + mgChamp('unite', 'Unité (pièce, mètre, boîte…)', '', ' placeholder="pièce"') + mgChamp('seuil', 'Prévenir quand il en reste (facultatif)', 'num')) +
    mgChamp('emplacement', eq ? 'Emplacement (facultatif)' : 'Étagère ou bac (ex. A-3)') +
    '<div class="row"><div>' + mgChamp('valeur_unit', 'Valeur à l\'unité (facultatif)', 'num') + '</div><div style="flex:none;width:110px">' + mgChoix('devise', 'Monnaie', mgDevises()) + '</div></div>' +
    mgPhotoBloc('facture', 'Photo de la facture (si une valeur est écrite)', false, true) +
    mgPhotoBloc('photo', 'Photo de l\'article', true) +
    mgChamp('note', 'Note (facultatif)');
  view(h, '<button class="sec" onclick="MG.f=null;mgAccueil()">Annuler</button><button id="mgOk" onclick="mgNouveauOk()">Enregistrer</button>', 'magForm');
}
function mgNouveauOk() {
  mgGarder(); var f = MG.f, eq = f.genre === 'equipement', m = mgMag();
  if (!String(f.nom || '').trim()) return alerte('Écrivez le nom de l\'article.');
  var q = eq ? 1 : mgNum(f.quantite);
  if (!eq && (q === null || isNaN(q) || q < 0)) return alerte('Écrivez combien il y en a au magasin maintenant (0 s\'il n\'y en a pas).');
  var v = mgNum(f.valeur_unit); if (isNaN(v) || (v !== null && v < 0)) return alerte('Valeur illisible. Écrivez seulement les chiffres, ou laissez vide.');
  if (!eq && f.seuil !== '' && f.seuil !== undefined && isNaN(mgNum(f.seuil))) return alerte('Le seuil doit être un nombre.');
  if (!f.photo) return alerte('Prenez la photo de l\'article.');
  if (v !== null && !f.facture && !confirm('Valeur sans photo de facture : elle sera marquée « sans facture ». Continuer ?')) return;
  mgEnvoyer({ op: 'article', genre: f.genre, nom: f.nom, categorie: f.categorie, code_barre: f.code_barre, serie: f.serie, lieu: eq ? f.lieu : m.code, fixe: !!f.fixe,
    quantite: q, unite: f.unite, seuil: f.seuil, emplacement: f.emplacement, valeur_unit: v === null ? '' : v, devise: f.devise, facture: v === null ? '' : f.facture || '', photo: f.photo, note: f.note }, 'mgOk',
  function (d) { mgArticle(d.fait, 'Article ' + d.fait + ' enregistré.' + (String(f.code_barre || '').trim() ? '' : ' Imprimez ou écrivez son étiquette : ' + d.fait + '.')); });
}

/* ---------- Fiche d'un article ---------- */
function mgArticle(id, msg) {
  var a = mgArt(id); if (!a) return mgAccueil('', 'Article introuvable. Touchez Actualiser.');
  MG.f = null;
  var m = mgMag(), eq = a.genre === 'equipement', qm = mgQteMag(a);
  var h = '<h1>' + esc(a.nom) + '</h1><div class="sub">' + esc(a.id) + (a.code_barre ? ' · code ' + esc(a.code_barre) : '') + ' · ' + esc(a.categorie || '') + (eq ? ' · équipement' + (a.serie ? ' n° ' + esc(a.serie) : '') : '') + '</div>';
  if (msg) h += '<div class="okb">' + esc(msg) + '</div>';
  h += '<img id="mgImg" class="hidden" style="max-width:100%;max-height:260px;border-radius:10px"><div class="mut" id="mgImg_m"></div>';
  var lieux = Object.keys(a.qte || {}).filter(function (k) { return a.qte[k] > 0; });
  if (eq) h += '<div class="card"><b>Endroit : ' + esc(mgLieuNom(a.lieu)) + '</b>' + (a.fixe ? ' <span class="badge">fixe</span>' : '') + (a.emplacement ? '<div class="mut">' + esc(a.emplacement) + '</div>' : '') + '</div>';
  else h += '<div class="card"><div class="big">' + fmt(qm) + ' ' + esc(mgUnite(a, qm)) + ' au magasin</div>' + (a.emplacement ? '<div class="mut">Étagère ' + esc(a.emplacement) + '</div>' : '') +
    (a.seuil !== null && a.seuil !== undefined ? '<div class="mut">Prévenir à ' + fmt(a.seuil) + (qm <= a.seuil ? ' — <b style="color:var(--warn)">stock bas</b>' : '') + '</div>' : '') +
    (lieux.filter(function (k) { return k !== m.code; }).length ? '<div class="mut" style="margin-top:6px">Ailleurs : ' + lieux.filter(function (k) { return k !== m.code; }).map(function (k) { return esc(mgLieuNom(k)) + ' ' + fmt(a.qte[k]); }).join(' · ') + '</div>' : '') + '</div>';
  h += '<div class="note">' + (a.valeur === null || a.valeur === undefined ? '💲 <b>Valeur à trouver</b> : aucune facture enregistrée.' : '💲 ' + mgVal(a.valeur, a.devise) + ' l\'unité (dernier achat)' + (a.facture ? ' · facture ✓' : a.valeur_source ? ' · source : ' + esc(a.valeur_source) : ' · <b>sans facture</b>')) + '</div>';
  (a.en_route || []).forEach(function (r) { h += '<div class="wait">📦 ' + fmt(r.quantite) + ' en route vers ' + esc(mgLieuNom(r.vers)) + ' depuis le ' + esc(dfr(String(r.le).slice(0, 10)).slice(0, 5)) + '. La réception se confirme sur le téléphone qui reçoit.</div>'; });
  if (a.panne) h += '<div class="err">⚠️ En panne depuis le ' + esc(dfr(String(a.panne.le).slice(0, 10)).slice(0, 5)) + ' (' + esc(mgLieuNom(a.panne.lieu)) + ') : ' + esc(a.panne.note || '') + '</div>';
  var bt = function (g, t, cls) { return '<button class="' + (cls || 'sec') + '" style="flex:1 1 45%" onclick="mgMouvement(\'' + g + '\',\'' + esc(a.id) + '\')">' + t + '</button>'; };
  h += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">';
  if (eq) {
    if (!a.lieu) h += bt('entree', MG_NOMS.entree, '');
    else if (a.lieu === m.code) h += bt('sortie', '📤 Envoyer à une station ou un camion', '');
    else h += bt('deplacement', MG_NOMS.deplacement, '') + bt('retour', MG_NOMS.retour);
    if (a.lieu) h += a.panne ? bt('repare', MG_NOMS.repare) : bt('panne', '⚠️ Signaler une panne');
    if (a.lieu) h += bt('rebut', MG_NOMS.rebut);
  } else {
    h += bt('entree', MG_NOMS.entree, '') + bt('sortie', MG_NOMS.sortie, '') + bt('comptage', MG_NOMS.comptage);
    if (lieux.some(function (k) { return k !== m.code; })) h += bt('retour', MG_NOMS.retour);
    if (qm > 0) h += bt('rebut', MG_NOMS.rebut);
  }
  h += '<button class="sec" style="flex:1 1 45%" onclick="mgModifier(\'' + esc(a.id) + '\')">✏️ Modifier</button><button class="sec" style="flex:1 1 45%" onclick="mgEtiquettes([\'' + esc(a.id) + '\'])">🏷️ Étiquette</button></div>';
  var hist = (MG.d.mouvements || []).filter(function (x) { return x.article === a.id; });
  if (hist.length) h += '<h2>Mouvements</h2>' + hist.slice(0, 15).map(mgMvLigne).join('');
  if (a.note) h += '<p class="mut">Note : ' + esc(a.note) + '</p>';
  view(h, '<button class="sec" onclick="mgAccueil()">Retour</button><button onclick="mgScanner()">🔳 Scanner</button>', 'magArticle');
  mgVoirPhoto(a.photo_id, 'mgImg');
}

/* ---------- Mouvements ---------- */
function mgMouvement(genre, id) {
  var a = mgArt(id); if (!a) return mgAccueil();
  var m = mgMag(), eq = a.genre === 'equipement';
  if (!MG.f || MG.f.ecran !== 'mv' || MG.f.genre !== genre || MG.f.article !== id) MG.f = { ecran: 'mv', cid: mgCid(), genre: genre, article: id, devise: a.devise || 'HTG', quantite: eq ? 1 : '' };
  var f = MG.f, h = '<h1>' + (MG_NOMS[genre] || genre) + '</h1><div class="sub"><b>' + esc(a.nom) + '</b> · ' + esc(a.id) + (eq ? ' · ' + esc(mgLieuNom(a.lieu)) : ' · ' + fmt(mgQteMag(a)) + ' au magasin') + '</div>';
  var qte = eq ? '' : mgChamp('quantite', 'Quantité (' + esc(mgUnite(a, 2)) + ')', 'num');
  if (genre === 'entree') h += '<div class="note">Achat ou pièce qui arrive au magasin. Avec la facture, la valeur est sûre.</div>' + qte +
    '<div class="row"><div>' + mgChamp('valeur_unit', 'Prix à l\'unité sur la facture', 'num') + '</div><div style="flex:none;width:110px">' + mgChoix('devise', 'Monnaie', mgDevises()) + '</div></div>' +
    mgPhotoBloc('facture', 'Photo de la facture', false, true) + mgChamp('note', 'Fournisseur ou note (facultatif)');
  else if (genre === 'sortie' || genre === 'deplacement') {
    if (!f.vers) { var o0 = mgLieuxOpts(function (l) { return l.code !== (eq ? a.lieu : m.code) && (genre === 'deplacement' || l.genre !== 'magasin'); })[0]; f.vers = o0 ? o0[0] : ''; }
    h += '<div class="note">' + (genre === 'sortie' ? 'La pièce part du magasin. Elle reste « en route » jusqu\'à ce que la station ou le camion confirme sur son téléphone.' : 'L\'équipement change d\'endroit. Le téléphone qui le reçoit confirme.') + '</div>' + qte +
      mgChoix('vers', 'Vers', mgLieuxOpts(function (l) { return l.code !== (eq ? a.lieu : m.code) && (genre === 'deplacement' || l.genre !== 'magasin'); })) +
      mgChamp('note', 'Pour quoi (ex. « réparation pompe Brochette ») — facultatif') + mgPhotoBloc('photo', 'Photo (facultatif)', false);
  } else if (genre === 'retour') {
    var ailleurs = Object.keys(a.qte || {}).filter(function (k) { return k !== m.code && a.qte[k] > 0; });
    if (!eq && !f.de) f.de = ailleurs[0] || '';
    h += (eq ? '<div class="note">L\'équipement revient au magasin depuis ' + esc(mgLieuNom(a.lieu)) + '.</div>' : qte + mgChoix('de', 'D\'où', ailleurs.map(function (k) { return [k, mgLieuNom(k) + ' (' + fmt(a.qte[k]) + ')']; }))) +
      mgChamp('note', 'Pourquoi (facultatif)') + mgPhotoBloc('photo', 'Photo (facultatif)', false);
  } else if (genre === 'comptage') h += '<div class="note">Comptez ce qui est sur l\'étagère et écrivez le nombre. L\'écart avec le système est gardé.</div>' + mgChamp('compte', 'Nombre compté sur l\'étagère', 'num') + mgChamp('note', 'Note (facultatif)');
  else if (genre === 'panne') h += mgChamp('note', 'Ce qui ne marche pas') + mgPhotoBloc('photo', 'Photo de la panne', true);
  else if (genre === 'repare') h += mgChamp('note', 'Ce qui a été fait (et par qui)') + mgPhotoBloc('photo', 'Photo (facultatif)', false);
  else if (genre === 'rebut') h += qte + mgChamp('note', 'Pourquoi il est jeté') + mgPhotoBloc('photo', 'Photo (facultatif)', false);
  view(h, '<button class="sec" onclick="mgArticle(\'' + esc(id) + '\')">Annuler</button><button id="mgOk" onclick="mgMouvementOk()">Enregistrer</button>', 'magForm');
}
function mgMouvementOk() {
  mgGarder(); var f = MG.f, a = mgArt(f.article); if (!a) return;
  var eq = a.genre === 'equipement', p = { op: 'mouvement', genre: f.genre, article: f.article, note: f.note || '' };
  if (!eq && ['entree', 'sortie', 'retour', 'rebut'].indexOf(f.genre) >= 0) {
    var q = mgNum(f.quantite); if (q === null || isNaN(q) || !(q > 0)) return alerte('Écrivez la quantité.');
    p.quantite = q;
  } else p.quantite = 1;
  if (f.genre === 'entree') {
    var v = mgNum(f.valeur_unit); if (isNaN(v) || (v !== null && v < 0)) return alerte('Prix illisible. Écrivez seulement les chiffres, ou laissez vide.');
    if (v === null && !confirm('Sans prix, l\'entrée sera marquée « valeur à trouver ». Continuer ?')) return;
    if (v !== null && !f.facture && !confirm('Prix sans photo de facture : il sera marqué « sans facture ». Continuer ?')) return;
    p.valeur_unit = v === null ? '' : v; p.devise = f.devise; p.facture = v === null ? '' : f.facture || '';
  }
  if (f.genre === 'sortie' || f.genre === 'deplacement') { if (!f.vers) return alerte('Choisissez où ça va.'); p.vers = f.vers; }
  if (f.genre === 'retour' && !eq) { if (!f.de) return alerte('Choisissez d\'où ça revient.'); p.de = f.de; }
  if (f.genre === 'comptage') { var c = mgNum(f.compte); if (c === null || isNaN(c) || c < 0) return alerte('Écrivez le nombre compté.'); p.compte = c; }
  if ((f.genre === 'panne' || f.genre === 'repare' || f.genre === 'rebut') && !String(f.note || '').trim()) return alerte(f.genre === 'panne' ? 'Décrivez la panne.' : f.genre === 'repare' ? 'Écrivez ce qui a été fait.' : 'Écrivez pourquoi.');
  if (f.genre === 'panne' && !f.photo) return alerte('Prenez une photo de la panne.');
  if (f.photo) p.photo = f.photo;
  var id = f.article, g = f.genre;
  mgEnvoyer(p, 'mgOk', function () { mgArticle(id, (MG_NOMS[g] || g).replace(/^\S+\s/, '') + ' enregistré(e).'); });
}
function mgModifier(id) {
  var a = mgArt(id); if (!a) return;
  if (!MG.f || MG.f.ecran !== 'modif' || MG.f.article !== id) MG.f = { ecran: 'modif', cid: mgCid(), article: id, nom: a.nom, categorie: a.categorie, code_barre: a.code_barre, unite: a.unite, serie: a.serie, emplacement: a.emplacement, seuil: a.seuil === null ? '' : a.seuil, note: a.note };
  var eq = a.genre === 'equipement';
  var h = '<h1>✏️ ' + esc(a.nom) + '</h1><div class="sub">' + esc(a.id) + '. La quantité et l\'endroit ne se changent pas ici : ils viennent des mouvements (Entrée, Sortie, Comptage…).</div>' +
    mgChamp('nom', 'Nom') + mgChoix('categorie', 'Catégorie', ((MG.d && MG.d.categories) || ['Autre']).map(function (c) { return [c, c]; })) + mgChamp('code_barre', 'Code de l\'étiquette ou code-barres') +
    (eq ? mgChamp('serie', 'Numéro de série') : mgChamp('unite', 'Unité') + mgChamp('seuil', 'Prévenir quand il en reste', 'num')) + mgChamp('emplacement', 'Étagère ou emplacement') + mgChamp('note', 'Note') +
    mgPhotoBloc('photo', 'Nouvelle photo', false);
  view(h, '<button class="sec" onclick="mgArticle(\'' + esc(id) + '\')">Annuler</button><button id="mgOk" onclick="mgModifierOk()">Enregistrer</button>', 'magForm');
}
function mgModifierOk() {
  mgGarder(); var f = MG.f, p = { op: 'modifier', article: f.article };
  ['nom', 'categorie', 'code_barre', 'unite', 'serie', 'emplacement', 'seuil', 'note'].forEach(function (k) { if (f[k] !== undefined && f[k] !== null) p[k] = f[k]; });
  if (f.photo) p.photo = f.photo;
  var id = f.article; mgEnvoyer(p, 'mgOk', function () { mgArticle(id, 'Modifié.'); });
}

/* ---------- Listes ---------- */
function mgChercher() { var v = window.prompt('Nom, numéro ou code de l\'article'); if (v === null) return; MG.q = v.trim(); var a = mgTrouver(MG.q); if (a) return mgArticle(a.id); mgListe(); }
function mgListe(choisir, titre) {
  var m = mgMag(), arts = ((MG.d && MG.d.articles) || []).slice(), q = (MG.q || '').toLowerCase();
  MG.choisir = choisir || null;
  if (q) arts = arts.filter(function (a) { return (a.nom + ' ' + a.id + ' ' + (a.code_barre || '') + ' ' + (a.categorie || '') + ' ' + (a.serie || '')).toLowerCase().indexOf(q) >= 0; });
  if (MG.cat) arts = arts.filter(function (a) { return a.categorie === MG.cat; });
  arts.sort(function (x, y) { return x.nom.toLowerCase() < y.nom.toLowerCase() ? -1 : 1; });
  var h = '<h1>' + esc(titre || '📋 Stock') + '</h1>' +
    '<div class="row"><div><input id="mgQ" placeholder="Chercher…" value="' + esc(MG.q || '') + '" oninput="MG.q=this.value" onkeydown="if(event.key===\'Enter\')mgListe(MG.choisir,' + esc(JSON.stringify(titre || '')).replace(/"/g, '&quot;') + ')"></div><div style="flex:none"><button class="sec" onclick="MG.q=$(\'mgQ\').value;mgListe(MG.choisir,' + esc(JSON.stringify(titre || '')).replace(/"/g, '&quot;') + ')">🔎</button></div></div>' +
    '<select onchange="MG.cat=this.value;mgListe(MG.choisir,' + esc(JSON.stringify(titre || '')).replace(/"/g, '&quot;') + ')" style="margin-top:8px"><option value="">Toutes les catégories</option>' + ((MG.d && MG.d.categories) || []).map(function (c) { return '<option' + (c === MG.cat ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>';
  if (!arts.length) h += '<div class="note">Aucun article' + (q || MG.cat ? ' pour cette recherche' : ' encore. Touchez « Nouvel article » à l\'accueil') + '.</div>';
  h += arts.map(function (a) {
    var eq = a.genre === 'equipement', qm = mgQteMag(a);
    return '<div class="card" style="cursor:pointer" onclick="' + (choisir ? 'MG.choisir(\'' + esc(a.id) + '\')' : 'mgArticle(\'' + esc(a.id) + '\')') + '"><div class="row"><div><b>' + esc(a.nom) + '</b><div class="mut">' + esc(a.id) + ' · ' + esc(a.categorie || '') + (a.emplacement ? ' · ' + esc(a.emplacement) : '') + '</div></div>' +
      '<div style="text-align:right">' + (eq ? esc(mgLieuNom(a.lieu)) : '<b>' + fmt(qm) + '</b> ' + esc(mgUnite(a, qm))) + (a.panne ? '<div style="color:var(--bad)">en panne</div>' : '') + (a.valeur === null || a.valeur === undefined ? '<div class="mut">valeur à trouver</div>' : '') + '</div></div></div>';
  }).join('');
  view(h, '<button class="sec" onclick="MG.q=\'\';MG.cat=\'\';mgAccueil()">Retour</button>', 'magListe');
}
function mgLieux() {
  var m = mgMag(), arts = (MG.d && MG.d.articles) || [];
  var h = '<h1>🏪 Stations et camions</h1><div class="sub">Ce que chaque endroit a reçu ou a d\'installé. Pour l\'équipement fixe d\'une station : ouvrez la station, puis « Enregistrer un équipement ici ».</div>';
  h += ((MG.d && MG.d.lieux) || []).filter(function (l) { return l.code !== m.code; }).map(function (l) {
    var n = arts.filter(function (a) { return (a.qte || {})[l.code] > 0; }).length, r = 0;
    arts.forEach(function (a) { (a.en_route || []).forEach(function (x) { if (x.vers === l.code) r++; }); });
    return '<div class="card" style="cursor:pointer" onclick="mgLieu(\'' + esc(l.code) + '\')"><div class="row"><div><b>' + (l.genre === 'camion' ? '🚚 ' : '🏪 ') + esc(l.nom) + '</b></div><div style="text-align:right">' + n + ' article(s)' + (r ? '<div style="color:var(--warn)">' + r + ' en route</div>' : '') + '</div></div></div>';
  }).join('');
  view(h, '<button class="sec" onclick="mgAccueil()">Retour</button>', 'magLieux');
}
function mgLieu(code) {
  var arts = ((MG.d && MG.d.articles) || []).filter(function (a) { return (a.qte || {})[code] > 0; });
  var h = '<h1>' + esc(mgLieuNom(code)) + '</h1>' +
    '<button class="bigbtn" onclick="MG.f=null;mgNouveau(\'\',\'' + esc(code) + '\')">➕ Enregistrer un équipement ici</button>';
  if (!arts.length) h += '<div class="note">Rien encore à cet endroit.</div>';
  h += arts.map(function (a) {
    return '<div class="card" style="cursor:pointer" onclick="mgArticle(\'' + esc(a.id) + '\')"><div class="row"><div><b>' + esc(a.nom) + '</b>' + (a.fixe ? ' <span class="badge">fixe</span>' : '') + '<div class="mut">' + esc(a.id) + (a.serie ? ' · n° ' + esc(a.serie) : '') + '</div></div><div style="text-align:right">' + fmt(a.qte[code]) + ' ' + esc(mgUnite(a, a.qte[code])) + (a.panne ? '<div style="color:var(--bad)">en panne</div>' : '') + '</div></div></div>';
  }).join('');
  view(h, '<button class="sec" onclick="mgLieux()">Retour</button>', 'magLieu');
}

/* ---------- Étiquettes (QR) ---------- */
function mgQr(texte, taille) {
  try {
    var q = qrcode(0, 'M'); q.addData(String(texte)); q.make();
    var n = q.getModuleCount(), c = (taille || 120) / (n + 8), s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 8) + ' ' + (n + 8) + '" width="' + (taille || 120) + '" height="' + (taille || 120) + '"><rect width="100%" height="100%" fill="#fff"/>';
    for (var r = 0; r < n; r++) for (var k = 0; k < n; k++) if (q.isDark(r, k)) s += '<rect x="' + (k + 4) + '" y="' + (r + 4) + '" width="1.02" height="1.02"/>';
    return s + '</svg>';
  } catch (e) { return '<div class="err">QR impossible</div>'; }
}
function mgEtiquettes(ids) {
  var arts = (MG.d && MG.d.articles) || [];
  if (!ids) {
    var h0 = '<h1>🏷️ Étiquettes</h1><div class="sub">Cochez les articles, puis « Voir les étiquettes ». Un article qui a déjà un code-barres ou une étiquette collée n\'en a pas besoin.</div>' +
      '<a href="#" onclick="[].slice.call(document.querySelectorAll(\'.mgE\')).forEach(function(x){x.checked=true});return false">Tout cocher</a>' +
      arts.map(function (a) { return '<label style="display:flex;gap:10px;align-items:center;margin:8px 0;font-weight:400;color:inherit"><input type="checkbox" class="mgE" value="' + esc(a.id) + '"' + (a.code_barre ? '' : ' checked') + ' style="width:22px;height:22px;margin:0;flex:none">' + esc(a.nom) + ' <span class="mut">' + esc(a.id) + (a.code_barre ? ' · a déjà le code ' + esc(a.code_barre) : '') + '</span></label>'; }).join('');
    return view(h0, '<button class="sec" onclick="mgAccueil()">Retour</button><button onclick="mgEtiquettes([].slice.call(document.querySelectorAll(\'.mgE:checked\')).map(function(x){return x.value}))">Voir les étiquettes</button>', 'magEtiq');
  }
  var l = ids.map(mgArt).filter(Boolean);
  if (!l.length) return alerte('Cochez au moins un article.');
  var h = '<h1 class="noPrint">🏷️ Étiquettes (' + l.length + ')</h1><div class="sub noPrint">Sur l\'ordinateur (version web) : « Imprimer » donne une feuille d\'étiquettes. Sur le téléphone : recopiez le numéro sur une étiquette, ou imprimez depuis la version web.</div>' +
    '<style>@media print{.top,.sect,.bar,.noPrint{display:none!important}.wrap{padding:0!important;max-width:none!important}}.mgLab{display:inline-flex;gap:8px;align-items:center;border:1px dashed #999;border-radius:6px;padding:6px 8px;margin:4px;width:250px;background:#fff;color:#000;vertical-align:top;page-break-inside:avoid}.mgLab b{display:block;font-size:15px}.mgLab span{font-size:11px;display:block;max-height:30px;overflow:hidden}</style><div>' +
    l.map(function (a) { return '<div class="mgLab">' + mgQr(a.id, 92) + '<div><span style="color:#c4161c;font-weight:700">RED REBEL</span><b>' + esc(a.id) + '</b><span>' + esc(a.nom) + '</span></div></div>'; }).join('') + '</div>';
  view(h, '<button class="sec" onclick="mgAccueil()">Retour</button>' + (WEB ? '<button onclick="window.print()">🖨️ Imprimer</button>' : ''), 'magEtiq2');
}

/* ======================= Station ou camion : « Équipement » =======================
 * Pendant l'essai : la station TST et le camion test. Recevoir une pièce envoyée par le magasin, voir l'équipement noté ici, signaler une panne. */
var EQ = { d: null, f: null };
function eqPossible() {
  var r = CFG.get('role', '');
  if (r === 'camion') return !!(CM.d && CM.d.equipement);
  return !r && !!(S.init && S.init.equipement);
}
function eqRetour() { if (CFG.get('role', '') === 'camion') camAccueil(); else accueil(); }
function eqEcran(msg, err) {
  var h = '<h1>🔧 Équipement</h1><div class="sub">Ce que le magasin a envoyé ici, et l\'équipement noté à cet endroit.</div>';
  if (err) h += '<div class="err">' + esc(err) + '</div>';
  if (msg) h += '<div class="okb">' + esc(msg) + '</div>';
  var d = EQ.d;
  if (!d) h += '<p class="mut">Chargement…</p>';
  else {
    if (d.a_recevoir.length) h += '<h2>📦 À recevoir (' + d.a_recevoir.length + ')</h2>' + d.a_recevoir.map(function (x) {
      return '<div class="wait"><b>' + esc(x.nom) + '</b> — ' + fmt(x.quantite) + '<div class="mut">Envoyé par ' + esc(x.de) + ' le ' + esc(dfr(String(x.le).slice(0, 10)).slice(0, 5)) + ' · ' + esc(x.article) + '</div>' +
        '<button style="margin-top:8px" onclick="eqRecu(\'' + esc(x.id) + '\')">✅ Je l\'ai reçu</button> <button class="sec" style="margin-top:8px" onclick="eqRecu(\'' + esc(x.id) + '\',1)">Reçu, avec un problème</button></div>';
    }).join('');
    h += '<h2>Ici</h2>';
    if (!d.articles.length) h += '<div class="note">Rien n\'est encore noté ici.</div>';
    h += d.articles.map(function (a) {
      return '<div class="card"><div class="row"><div><b>' + esc(a.nom) + '</b><div class="mut">' + esc(a.id) + (a.serie ? ' · n° ' + esc(a.serie) : '') + ' · ' + fmt(a.ici) + '</div>' + (a.panne ? '<div style="color:var(--bad)">⚠️ panne signalée le ' + esc(dfr(String(a.panne.le).slice(0, 10)).slice(0, 5)) + '</div>' : '') + '</div>' +
        (a.genre === 'equipement' && !a.panne ? '<div style="flex:none"><button class="sec" onclick="eqPanne(\'' + esc(a.id) + '\')">⚠️ Panne</button></div>' : '') + '</div></div>';
    }).join('');
  }
  view(h, '<button class="sec" onclick="eqRetour()">Retour</button><button class="sec" onclick="eqCharger(true)">🔄 Actualiser</button>', 'equipement');
}
function eqCharger(manuel) {
  if (!EQ.d) eqEcran();
  api('equipement', { payload: { op: 'liste' } }).then(function (d) { EQ.d = d; if (S.ecran === 'equipement') eqEcran(manuel ? 'À jour.' : ''); })
    .catch(function (e) { if (S.ecran === 'equipement') eqEcran('', e && e.reseau ? 'Pas de connexion. Cet écran a besoin d\'internet.' : (e && e.erreur) || 'Erreur.'); });
}
function eqRecu(id, probleme) {
  var note = '';
  if (probleme) { note = window.prompt('Quel problème ? (pièce abîmée, il en manque…)'); if (!note || !note.trim()) return; }
  api('equipement', { payload: { op: 'recu', mouvement: id, note: note, cid: mgCid() } }).then(function (d) { EQ.d = d; eqEcran('Réception enregistrée. Merci.'); })
    .catch(function (e) { alerte(e && e.reseau ? 'Pas de connexion. Réessayez quand il y a du signal.' : (e && e.erreur) || 'Erreur.'); });
}
function eqPanne(id) {
  var a = ((EQ.d && EQ.d.articles) || []).filter(function (x) { return x.id === id; })[0]; if (!a) return;
  if (!MG.f || MG.f.ecran !== 'eqPanne' || MG.f.article !== id) MG.f = { ecran: 'eqPanne', cid: mgCid(), article: id };
  var h = '<h1>⚠️ Panne</h1><div class="sub"><b>' + esc(a.nom) + '</b> · ' + esc(a.id) + '</div>' + mgChamp('note', 'Ce qui ne marche pas') + mgPhotoBloc('photo', 'Photo de la panne', true);
  view(h, '<button class="sec" onclick="MG.f=null;eqEcran()">Annuler</button><button id="eqOk" onclick="eqPanneOk()">Envoyer</button>', 'eqForm');
}
function eqPanneOk() {
  mgGarder(); var f = MG.f;
  if (!String(f.note || '').trim()) return alerte('Décrivez la panne.');
  if (!f.photo) return alerte('Prenez une photo de la panne.');
  var b = $('eqOk'); b.disabled = true; b.textContent = 'Envoi…';
  mgPosition().then(function (g) { return api('equipement', { payload: { op: 'panne', article: f.article, note: f.note, photo: f.photo, cid: f.cid, lat: g && g.lat, lon: g && g.lon } }); })
    .then(function (d) { MG.f = null; EQ.d = d; eqEcran('Panne signalée au bureau.'); })
    .catch(function (e) { b.disabled = false; b.textContent = 'Envoyer'; alerte(e && e.reseau ? 'Pas de connexion. Réessayez quand il y a du signal (le formulaire reste rempli).' : (e && e.erreur) || 'Erreur.'); });
}

/* ======================= Tableau de bord : onglet « Magasin » (lecture seule) ======================= */
var MGT = { mag: 'CARREFOUR', d: null, voir: '' };
function ongletMagasin(mag) {
  if (mag) MGT.mag = mag;
  charge();
  call('magasin', { magasin: MGT.mag }).then(function (d) { MGT.d = d; rendreMagasin(); }).catch(errTab);
}
function rendreMagasin() {
  var d = MGT.d, h = entete(), nom = function (c) { return d.noms[c] || c; };
  var vals = function (v) { var k = Object.keys(v || {}); return k.length ? k.map(function (x) { return fmt(v[x]) + ' ' + esc(x); }).join(' + ') : '—'; };
  h += '<div style="display:flex;gap:6px;flex-wrap:wrap">' + d.magasins.map(function (m) { return '<button class="' + (m.code === d.magasin.code ? '' : 'sec') + '" onclick="ongletMagasin(\'' + esc(m.code) + '\')">📦 ' + esc(m.nom) + '</button>'; }).join('') + '</div>';
  h += '<div class="note">Valeur = quantité × prix du dernier achat enregistré. Les articles sans valeur ne sont pas comptés : ils sont listés plus bas. Les quantités viennent des mouvements scannés.</div>';
  h += '<h2>Par endroit</h2><table><tr><th>Endroit</th><th class="n">Articles</th><th class="n">Valeur connue</th><th class="n">Sans valeur</th></tr>' +
    d.lieux.filter(function (l) { return l.articles > 0 || l.genre === 'magasin'; }).map(function (l) { return '<tr><td>' + esc(l.nom) + '</td><td class="n">' + l.articles + '</td><td class="t">' + vals(l.valeurs) + '</td><td class="n">' + (l.sans_valeur ? '<b style="color:var(--warn)">' + l.sans_valeur + '</b>' : '0') + '</td></tr>'; }).join('') + '</table>';
  if (d.en_route.length) h += '<h2>📦 En route, pas encore confirmé (' + d.en_route.length + ')</h2>' + d.en_route.map(function (x) { return '<div class="card"><b>' + esc(x.nom) + '</b> · ' + fmt(x.quantite) + ' → ' + esc(x.vers) + '<div class="mut">' + esc(x.article) + ' · parti le ' + esc(x.le) + '</div></div>'; }).join('');
  if (d.pannes.length) h += '<h2>⚠️ En panne (' + d.pannes.length + ')</h2>' + d.pannes.map(function (x) { return '<div class="card"><b>' + esc(x.nom) + '</b> · ' + esc(x.lieu) + '<div class="mut">' + esc(x.le) + ' · ' + esc(x.note) + '</div></div>'; }).join('');
  if (d.bas.length) h += '<div class="wait">📉 Stock bas : ' + d.bas.map(function (x) { return esc(x.nom) + ' (' + fmt(x.qte) + ' / seuil ' + fmt(x.seuil) + ')'; }).join(', ') + '</div>';
  if (d.sans_valeur.length) h += '<div class="note">💲 Valeur à trouver (' + d.sans_valeur.length + ') : ' + d.sans_valeur.map(function (x) { return esc(x.nom) + ' (' + esc(x.id) + ')'; }).join(', ') + '</div>';
  if (d.sans_facture.length) h += '<div class="note">🧾 Valeur sans facture (' + d.sans_facture.length + ') : ' + d.sans_facture.map(function (x) { return esc(x.nom) + ' (' + esc(x.id) + ')'; }).join(', ') + '</div>';
  h += '<h2>Articles (' + d.articles.length + ')</h2>';
  if (!d.articles.length) h += '<div class="note">Aucun article enregistré dans ce magasin.</div>';
  h += d.articles.map(function (a) {
    var ou = Object.keys(a.qte).filter(function (k) { return a.qte[k] > 0; }).map(function (k) { return esc(nom(k)) + ' ' + fmt(a.qte[k]); }).join(' · ') || 'nulle part';
    return '<div class="card" style="cursor:pointer" onclick="if(event.target.closest(\'.mgNoClic\'))return;MGT.voir=MGT.voir===\'' + esc(a.id) + '\'?\'\':\'' + esc(a.id) + '\';MGT.edit=\'\';MGT.val=\'\';MGT.aller=!!MGT.voir;rendreMagasin()"><div class="row"><div><b>' + esc(a.nom) + '</b>' + (a.fixe ? ' <span class="badge">fixe</span>' : '') + '<div class="mut">' + esc(a.id) + ' · ' + esc(a.categorie) + (a.serie ? ' · n° ' + esc(a.serie) : '') + '</div><div>' + ou + '</div></div>' +
      '<div style="text-align:right">' + (a.valeur === null ? '<span class="badge b-warn">valeur à trouver</span>' : fmt(a.valeur) + ' ' + esc(a.devise) + '<div class="mut">' + (a.facture ? 'facture ✓' : a.valeur_source ? 'source notée' : 'sans facture') + '</div>') + (a.panne ? '<div style="color:var(--bad)">en panne</div>' : '') + '</div></div>' +
      (MGT.voir === a.id ? mgDirDetail(a) : '') + '</div>';
  }).join('');
  if (d.mouvements.length) h += '<h2>Derniers mouvements</h2><table><tr><th>Quand</th><th>Article</th><th>Mouvement</th><th class="n">Qté</th></tr>' + d.mouvements.slice(0, 40).map(function (m) {
    var a = d.articles.filter(function (x) { return x.id === m.article; })[0];
    return '<tr' + (m.annule ? ' style="opacity:.55"' : '') + '><td>' + esc(String(m.le).slice(8, 10) + '/' + String(m.le).slice(5, 7) + ' ' + String(m.le).slice(11, 16)) + '</td><td>' + esc(a ? a.nom : m.article) + '</td><td>' + (m.annule ? '<span class="badge b-bad">annulé</span> ' : '') + (MG_NOMS[m.genre] || esc(m.genre)) + (m.de_nom ? ' de ' + esc(m.de_nom) : '') + (m.vers_nom ? ' → ' + esc(m.vers_nom) : '') +
      (m.annule ? '' : m.statut === 'en_route' ? ' <span class="badge b-warn">en route</span>' : m.statut === 'recu' ? ' <span class="badge b-ok">reçu</span>' : '') + (m.note ? '<div class="mut">' + esc(m.note) + '</div>' : '') + '</td><td class="n">' + fmt(m.quantite) + '</td></tr>';
  }).join('') + '</table>';
  view(h);
  if (MGT.voir) { var av = d.articles.filter(function (x) { return x.id === MGT.voir; })[0]; if (av && av.photo_id) mgVoirPhoto(av.photo_id, 'mgD_' + av.id, 'dir'); if (MGT.aller) { var el = $('mgDet'); if (el) el.scrollIntoView(); MGT.aller = false; } }
}

/* m1.51 (propriétaire, 30/11/2026) : la direction corrige la fiche, met la valeur (avec sa source), annule un mouvement (avec un motif),
 * ou retire un article. Rien n'est effacé : le mouvement annulé reste visible, barré, avec qui et pourquoi. La comptabilité voit seulement. */
var MGT_CH = [['nom', 'Nom'], ['categorie', 'Catégorie'], ['code_barre', 'Code de l\'étiquette ou code-barres'], ['unite', 'Unité'], ['serie', 'Numéro de série'], ['emplacement', 'Étagère ou emplacement'], ['seuil', 'Prévenir quand il en reste'], ['note', 'Note']];
function mgDirGestion() { return D && D.utilisateur && D.utilisateur.role === 'management'; }
function mgDirDetail(a) {
  var d = MGT.d, g = mgDirGestion(), nom = function (c) { return d.noms[c] || c; };
  var h = '<div id="mgDet" class="mgNoClic" style="cursor:default;margin-top:10px;border-top:1px solid var(--sec);padding-top:10px">' +
    '<img id="mgD_' + esc(a.id) + '" class="hidden" style="max-width:100%;max-height:260px;border-radius:8px"><div class="mut" id="mgD_' + esc(a.id) + '_m"></div>';
  if (a.valeur_source) h += '<div class="mut">Source de la valeur : ' + esc(a.valeur_source) + '</div>';
  if (a.note) h += '<div class="mut">Note : ' + esc(a.note) + '</div>';
  if (g) {
    if (MGT.edit === a.id) {
      h += '<h3>✏️ Corriger la fiche</h3>' + MGT_CH.filter(function (c) { return a.genre === 'equipement' ? ['unite', 'seuil'].indexOf(c[0]) < 0 : c[0] !== 'serie'; }).map(function (c) {
        if (c[0] === 'categorie') return '<label>' + c[1] + '</label><select id="mge_categorie">' + (d.categories || []).map(function (x) { return '<option' + (x === a.categorie ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select>';
        var v = c[0] === 'seuil' ? (a.seuil === null ? '' : a.seuil) : (a[c[0]] || '');
        return '<label>' + c[1] + '</label><input id="mge_' + c[0] + '" value="' + esc(String(v)) + '"' + (c[0] === 'seuil' ? ' inputmode="decimal"' : '') + '>';
      }).join('') + '<div style="display:flex;gap:8px;margin-top:10px"><button class="sec" onclick="MGT.edit=\'\';rendreMagasin()">Annuler</button><button id="mgeOk" onclick="mgDirModifier(\'' + esc(a.id) + '\')">Enregistrer</button></div>';
    } else h += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="sec" onclick="MGT.edit=\'' + esc(a.id) + '\';rendreMagasin()">✏️ Corriger la fiche</button><button class="danger" onclick="mgDirRetirer(\'' + esc(a.id) + '\')">Retirer l\'article</button></div>';
  }
  var mv = d.mouvements.filter(function (m) { return m.article === a.id; });
  h += '<h3>Mouvements de cet article</h3>' + (mv.length ? '' : '<p class="mut">Aucun.</p>') + mv.map(function (m) {
    var t = (MG_NOMS[m.genre] || esc(m.genre)) + ' · ' + fmt(m.quantite) + (m.de_nom ? ' · de ' + esc(m.de_nom) : '') + (m.vers_nom ? ' → ' + esc(m.vers_nom) : '') +
      ((m.genre === 'entree' || m.genre === 'installation') ? ' · ' + (m.valeur_unit === null ? '<b style="color:var(--warn)">valeur à trouver</b>' : fmt(m.valeur_unit) + ' ' + esc(m.devise) + ' l\'unité' + (m.facture_id ? ' (facture ✓)' : m.valeur_source ? ' (source : ' + esc(m.valeur_source) + ')' : ' (sans facture)')) : '') +
      (m.annule ? '' : m.statut === 'en_route' ? ' <span class="badge b-warn">en route</span>' : m.statut === 'recu' ? ' <span class="badge b-ok">reçu</span>' : '');
    var x = '<div class="note" style="' + (m.annule ? 'opacity:.6' : '') + '"><div class="mut">' + esc(m.id) + ' · ' + esc(m.le) + ' · ' + esc(m.par || '') + '</div>' + (m.annule ? '<s>' + t + '</s>' : t) +
      (m.note ? '<div class="mut">' + esc(m.note) + '</div>' : '') +
      (m.annule ? '<div style="color:var(--bad)">Annulé le ' + esc(m.annule_le) + ' par ' + esc(m.annule_par) + ' : ' + esc(m.motif_annulation) + '</div>' : '');
    if (g && !m.annule) {
      if (MGT.val === m.id) x += '<div class="row" style="margin-top:8px"><div><label>Valeur à l\'unité</label><input id="mgv_v" inputmode="decimal" value="' + (m.valeur_unit === null ? '' : m.valeur_unit) + '"></div><div style="flex:none;width:100px"><label>Monnaie</label><select id="mgv_d">' + (d.devises || ['HTG', 'USD']).map(function (x2) { return '<option' + (x2 === (m.devise || 'HTG') ? ' selected' : '') + '>' + x2 + '</option>'; }).join('') + '</select></div></div>' +
        '<label>D\'où vient cette valeur (obligatoire)</label><input id="mgv_s" placeholder="ex. facture Sodigaz n° 1234 du 12/11" value="' + esc(m.valeur_source || '') + '">' +
        '<div style="display:flex;gap:8px;margin-top:8px"><button class="sec" onclick="MGT.val=\'\';rendreMagasin()">Annuler</button><button id="mgvOk" onclick="mgDirValeur(\'' + esc(m.id) + '\')">Enregistrer la valeur</button></div>';
      else x += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' + ((m.genre === 'entree' || m.genre === 'installation') ? '<button class="sec" onclick="MGT.val=\'' + esc(m.id) + '\';rendreMagasin()">💲 ' + (m.valeur_unit === null ? 'Mettre la valeur' : 'Corriger la valeur') + '</button>' : '') +
        '<button class="sec" onclick="mgDirAnnuler(\'' + esc(m.id) + '\')">↩️ Annuler ce mouvement</button></div>';
    }
    return x + '</div>';
  }).join('') + '</div>';
  return h;
}
function mgDirApres(r) { MGT.d = r; MGT.edit = ''; MGT.val = ''; rendreMagasin(); if (r.msg) alerte(r.msg); }
function mgDirErr(b, t) { return function (e) { var x = b && $(b); if (x) { x.disabled = false; x.textContent = t; } alerte(e && e.reseau ? 'Pas de connexion. Rien n\'est changé.' : (e && e.erreur) || 'Erreur.'); }; }
function mgDirModifier(id) {
  var p = { magasin: MGT.d.magasin.code, article: id };
  MGT_CH.forEach(function (c) { var el = $('mge_' + c[0]); if (el) p[c[0]] = el.value; });
  var b = $('mgeOk'); b.disabled = true; b.textContent = 'Envoi…';
  call('magasinModifier', p).then(mgDirApres).catch(mgDirErr('mgeOk', 'Enregistrer'));
}
function mgDirValeur(mid) {
  var v = String($('mgv_v').value).replace(/[\s  ]/g, '').replace(',', '.'), s = $('mgv_s').value.trim();
  if (!v || !isFinite(Number(v)) || Number(v) < 0) return alerte('Écrivez la valeur à l\'unité (chiffres seulement).');
  if (!s) return alerte('Écrivez d\'où vient cette valeur (facture, reçu, devis…).');
  var b = $('mgvOk'); b.disabled = true; b.textContent = 'Envoi…';
  call('magasinValeur', { magasin: MGT.d.magasin.code, mouvement: mid, valeur_unit: v, devise: $('mgv_d').value, source: s }).then(mgDirApres).catch(mgDirErr('mgvOk', 'Enregistrer la valeur'));
}
function mgDirAnnuler(mid) {
  var motif = window.prompt('Annuler le mouvement ' + mid + ' ?\n\nIl restera visible, barré, et ne comptera plus dans le stock.\nPourquoi l\'annuler ?');
  if (motif === null) return; if (!motif.trim()) return alerte('Il faut écrire pourquoi.');
  call('magasinAnnuler', { magasin: MGT.d.magasin.code, mouvement: mid, motif: motif.trim() }).then(mgDirApres).catch(mgDirErr());
}
function mgDirRetirer(id, motif, forcer) {
  if (!motif) { motif = window.prompt('Retirer l\'article ' + id + ' des listes ?\n\nSes mouvements restent dans la feuille. Pourquoi le retirer ?'); if (motif === null) return; if (!motif.trim()) return alerte('Il faut écrire pourquoi.'); }
  call('magasinRetirer', { magasin: MGT.d.magasin.code, article: id, motif: motif.trim(), forcer: !!forcer }).then(function (r) { MGT.voir = ''; mgDirApres(r); }).catch(function (e) {
    if (e && e.code === 'CONFIRMER') { if (confirm(e.erreur + '\n\nRetirer quand même ?')) mgDirRetirer(id, motif, true); return; }
    mgDirErr()(e);
  });
}
