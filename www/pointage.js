/* ======================= Pointage des employés (application 1.53.0, serveur m1.66, propriétaire 02/12/2026) =======================
 * Sur le téléphone d'une station ou d'un camion, chaque employé pointe son arrivée et son départ : son nom, un selfie pris maintenant
 * (appareil photo de devant, jamais la galerie), l'heure et la position GPS. Plusieurs employés peuvent pointer sur le même téléphone,
 * et la même personne plusieurs fois dans la journée.
 * « Sur place » = 100 m autour de la station. GPS trop imprécis pour le dire : « position imprécise », jamais « hors station ».
 * Hors station, sans GPS, ou pointage oublié : l'employé écrit une raison, la direction confirme ou refuse.
 * Le pointage se garde sur le téléphone et part tout seul dès qu'il y a du signal (même file que les photos). */
var PT = { att: null, envoi: false, sel: '', autre: false };
function ptCamion() { return CFG.get('role', '') === 'camion'; }
function ptInfo() {
  var i = ptCamion() ? (CM.d || CFG.get('camInit', null)) : (S.init || CFG.get('init', null));
  return (i && i.pt) || null;
}
/* m1.69 (propriétaire, 02/12/2026) : un pointage refusé par le bureau est montré sur le téléphone, avec la raison, jusqu'à « J'ai compris ». */
function ptDecisions() { var o = {}; ((ptInfo() || {}).decisions || []).forEach(function (d) { o[d.cid] = d; }); return o; }
function ptRefusAVoir() { var vus = CFG.get('ptRefusVus', {}) || {}; return ((ptInfo() || {}).decisions || []).filter(function (d) { return d.statut === 'refusé' && !vus[d.cid]; }); }
function ptRefusVu(cid) {
  var vus = CFG.get('ptRefusVus', {}) || {}, lim = Date.now() - 10 * 864e5; vus[cid] = Date.now();
  Object.keys(vus).forEach(function (k) { if (vus[k] < lim) delete vus[k]; }); CFG.set('ptRefusVus', vus); ecranPointage();
}
function ptStatuts(force) {   // décisions du bureau : au plus toutes les 2 minutes (ou tout de suite à l'ouverture de l'écran)
  if (!ptPossible() || PT.stEnCours || (!force && Date.now() - (PT.stLe || 0) < 120000)) return Promise.resolve(false);
  PT.stEnCours = true;
  return api('pointageStatuts').then(function (pt) {
    PT.stLe = Date.now(); if (!pt) return false;
    if (ptCamion()) { if (CM.d) CM.d.pt = pt; var ci = CFG.get('camInit', null); if (ci) { ci.pt = pt; CFG.set('camInit', ci); } }
    else { if (S.init) S.init.pt = pt; var ini = CFG.get('init', null); if (ini) { ini.pt = pt; CFG.set('init', ini); } }
    return true;
  }, function () { PT.stLe = Date.now(); return false; }).then(function (ch) { PT.stEnCours = false; return ch; });
}
function ptLieu() { var i = ptInfo(); return (i && i.lieu) || (ptCamion() ? cmCode() : stationCode()) || ''; }
function ptPossible() { var r = CFG.get('role', ''); return !!CFG.get('jeton', '') && (!r || r === 'camion') && !!ptLieu(); }
function ptMiens() { var c = ptLieu(); return phTous().then(function (l) { PT.local = l.filter(function (r) { return r.genre === 'pointage' && r.station === c; }); return PT.local; }); }
function ptCorps(r) {
  return ['pointer', { payload: { cid: r.cid, pris_ms: r.pris_ms, photo: r.photo, employe_id: r.employe_id || '', employe: r.employe, sens: r.sens, oubli: r.oubli ? 1 : 0,
    heure_declaree: r.heure_declaree || '', visage: r.visage || '?', lat: r.lat === undefined ? '' : r.lat, lon: r.lon === undefined ? '' : r.lon, precision: r.precision || '', motif: r.motif || '' } }];
}
function ptFond() {
  if (!ptPossible()) return Promise.resolve([]);
  return ptMiens().then(function (l) { return l.filter(function (r) { return r.statut === 'attente'; }).map(function (r) { return { cid: r.cid, ordre: r.pris_ms, corps: ptCorps(r) }; }); }, function () { return []; });
}
/* Même règle que le bureau (Pointage.gs, ptGps_) : sert seulement à savoir s'il faut demander une raison. Le bureau décide. */
function ptDistance(a, b, c, d) {
  var R = 6371000, r = Math.PI / 180, dl = (c - a) * r, dn = (d - b) * r;
  var x = Math.sin(dl / 2) * Math.sin(dl / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dn / 2) * Math.sin(dn / 2);
  return Math.round(2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)));
}
function ptClasse(g) {
  var i = ptInfo() || {}, rayon = i.rayon || 100;
  if (ptCamion()) return { gps: g ? 'camion' : 'absent' };
  if (!g) return { gps: 'absent' };
  if (!i.position) return { gps: 'inconnu' };
  var d = ptDistance(i.position.lat, i.position.lon, g.lat, g.lon), p = Number(g.acc) || 0;
  if (d <= rayon) return { gps: 'ok', distance: d };
  if (p > rayon && d - p <= rayon) return { gps: 'imprecis', distance: d };
  return { gps: 'hors', distance: d };
}
/* Position : jamais bloquante. Sans position, le pointage se fait quand même, avec une raison. */
function ptPosition() {
  var G = NAT.Geolocation;
  var fini = function (pos) { return pos && pos.coords ? { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: Math.round(pos.coords.accuracy || 0) } : null; };
  if (G) return G.checkPermissions().then(function (p) { return p.location === 'granted' || p.coarseLocation === 'granted' ? p : G.requestPermissions(); })
    .then(function (p) { if (p.location !== 'granted' && p.coarseLocation !== 'granted') return null; return G.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }).then(fini); })
    .catch(function () { return null; });
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise(function (res) { navigator.geolocation.getCurrentPosition(function (p) { res(fini(p)); }, function () { res(null); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }); });
}
/* Selfie : appareil photo de devant, pris maintenant. */
function ptSelfie(suite) {
  var C = NAT.Camera, repli = function () {   // champ fichier hors de l'écran (#app est refait à chaque écran)
    var i = document.getElementById('ptInputG');
    if (!i) { i = document.createElement('input'); i.type = 'file'; i.id = 'ptInputG'; i.accept = 'image/*'; i.setAttribute('capture', 'user'); i.className = 'hidden'; i.onchange = function () { ptFichier(i); }; document.body.appendChild(i); }
    i.value = ''; i.click();
  };
  toast('Ouverture de l\'appareil photo…');
  if (!C || PT.repli) return repli();
  var appel;
  try { appel = C.getPhoto({ source: 'CAMERA', direction: 'FRONT', resultType: 'dataUrl', quality: 70, width: 900, correctOrientation: true, saveToGallery: false }); }
  catch (e) { PT.repli = true; return repli(); }
  appel.then(function (ph) { if (ph && ph.dataUrl) suite(ph.dataUrl); }, function (e) {
    var m = String((e && (e.message || e.errorMessage)) || e || '');
    if (/cancel/i.test(m)) return ecranPointage();
    if (/denied|permission/i.test(m)) return alerte('L\'appareil photo est bloqué pour RRD. Ouvrez Paramètres du téléphone > Applications > RRD > Autorisations > Appareil photo, puis choisissez « Autoriser ».');
    PT.repli = true; repli();
  });
}
function ptFichier(input) { var f = input.files && input.files[0]; if (f) ptImage(URL.createObjectURL(f)); }

/* ---------- Accueil ---------- */
function ptQui(l) {   // employés au travail maintenant : dernier pointage du jour = arrivée
  var i = ptInfo() || {}, auj = phJourHeure(Date.now()).date, vu = {}, tout = [], dec = ptDecisions();
  ((i.date === auj && i.aujourdhui) || []).forEach(function (r) { vu[r.cid] = 1; tout.push(r); });
  (l || []).forEach(function (r) { if (!vu[r.cid] && r.date === auj && r.statut !== 'rejete') tout.push({ cid: r.cid, employe_id: r.employe_id, employe: r.employe, sens: r.sens, heure: r.heure, statut: r.statut === 'attente' ? 'attente' : r.srv || 'ok' }); });
  tout = tout.map(function (r) { var d = dec[r.cid]; return d ? Object.assign({}, r, { statut: d.statut, note: d.note }) : r; });   // m1.69 : décision du bureau
  tout.sort(function (a, b) { return a.heure < b.heure ? -1 : 1; });
  var der = {}; tout.forEach(function (r) { if (r.statut !== 'refusé') der[r.employe_id || String(r.employe).toLowerCase()] = r; });
  return { tout: tout, presents: Object.keys(der).map(function (k) { return der[k]; }).filter(function (r) { return r.sens === 'entree'; }), dernier: der };
}
function ptAccueilHtml() {
  if (!ptPossible()) return '';
  var l = PT.local || [];
  var q = ptQui(l), n = q.presents.length;
  /* m1.70 (propriétaire, 02/12/2026) : bouton de pointage bien visible — carte bleue, deux gros boutons vert / rouge. */
  var ouvrir = 'PT.att=null;PT.oubli=false;ecranPointage()';
  return '<div class="ptCarte" onclick="' + ouvrir + '">' +
    '<div class="ptCarteT"><span class="ptCarteI">🕘</span><div><b>POINTAGE</b><div class="ptCarteS">Arrivée et départ des employés · selfie + GPS</div></div></div>' +
    '<div class="ptCarteB"><button class="ptBtn ptArr" onclick="event.stopPropagation();' + ouvrir + '">▶ ARRIVÉE</button><button class="ptBtn ptDep" onclick="event.stopPropagation();' + ouvrir + '">■ DÉPART</button></div>' +
    '<div class="ptCarteP">' + (n ? '🟢 Au travail : ' + q.presents.map(function (r) { return esc(r.employe); }).join(', ') : 'Personne n\'a pointé son arrivée.') + '</div></div>';
}
function ptRetour() { PT.msg = ''; PT.att = null; PT.oubli = false; if (ptCamion()) camAccueil(); else accueil(); }

/* ---------- Écran de pointage ---------- */
function ecranPointage(msg, err) {
  if (!ptPossible()) return;
  if (msg) PT.msg = msg; msg = PT.msg;
  if (Date.now() - (PT.stLe || 0) > 20000) ptStatuts(true).then(function (ch) { if (ch) fond('pointage', ecranPointage); });   // m1.69 : décisions du bureau à l'ouverture
  ptVisageCharger().catch(function () { });   // prépare la vérification du visage pendant que l'employé choisit son nom   // le message reste après l'envoi (l'écran est refait)
  ptMiens().catch(function () { return []; }).then(function (l) {
    var i = ptInfo() || {}, q = ptQui(l), emps = i.employes || [], noms = (CFG.get('ptNoms', []) || []);
    // m1.65 : les noms écrits sur ce téléphone restent dans la liste (sauf ceux que le bureau a déjà mis aux RH)
    var dansRh = {}; emps.forEach(function (e) { dansRh[String(e.nom).toLowerCase()] = 1; });
    var locaux = noms.filter(function (n) { return !dansRh[String(n).toLowerCase()]; });
    var h = '<h1>🕘 Pointage</h1><div class="sub">' + esc(ptCamion() ? ((CFG.get('camion', {}) || {}).nom || 'Camion') : ((CFG.get('station', {}) || {}).nom || '')) + ' · ' + phJourHeure(Date.now()).txt + '</div>';
    if (err) h += '<div class="err">' + esc(err) + '</div>';
    if (msg) h += '<div class="okb">' + esc(msg) + '</div>';
    var att = l.filter(function (r) { return r.statut === 'attente'; }).length;
    if (att) h += '<div class="wait">⏳ ' + att + ' pointage(s) en attente d\'envoi. Ils partiront tout seuls dès qu\'il y aura du signal.</div>';
    l.filter(function (r) { return r.statut === 'rejete' && !r.vu; }).forEach(function (r) {
      h += '<div class="err">❌ Pointage de ' + esc(r.employe) + ' (' + esc(r.heure) + ') refusé par le bureau :\n' + esc(r.erreur || '') + '\n<button class="sec" style="margin-top:8px" onclick="ptVu(\'' + esc(r.cid) + '\')">J\'ai compris</button></div>';
    });
    ptRefusAVoir().forEach(function (d) {   // m1.69
      h += '<div class="err">❌ ' + (d.sens === 'entree' ? 'Arrivée' : 'Départ') + ' de ' + esc(d.employe) + ' (' + esc(dfr(d.date).slice(0, 5)) + ' à ' + esc(d.heure) + ') refusé par le bureau' + (d.par ? ' (' + esc(d.par) + ')' : '') + ' :\n' + esc(d.note || '') +
        '\nCe pointage ne compte pas dans les heures. Voyez la direction si c\'est une erreur.\n<button class="sec" style="margin-top:8px" onclick="ptRefusVu(\'' + esc(d.cid) + '\')">J\'ai compris</button></div>';
    });
    if (!i.employes) h += '<div class="note">Liste des employés pas encore reçue (il faut du signal une première fois). Vous pouvez écrire votre nom.</div>';
    h += '<label for="ptEmp">Votre nom</label><select id="ptEmp" onchange="ptNomChange()"><option value="">— choisissez votre nom —</option>' +
      emps.map(function (e) { return '<option value="' + esc(e.id) + '"' + (PT.sel === e.id ? ' selected' : '') + '>' + esc(e.nom) + '</option>'; }).join('') +
      (locaux.length ? '<optgroup label="Ajoutés sur ce téléphone">' + locaux.map(function (n) { return '<option value="' + esc('@nom:' + n) + '"' + (PT.sel === '@nom:' + n ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') + '</optgroup>' : '') +
      '<option value="@autre"' + (PT.autre ? ' selected' : '') + '>Mon nom n\'est pas dans la liste</option></select>' +
      '<div id="ptAutreB" class="' + (PT.autre ? '' : 'hidden') + '"><label for="ptAutre">Écrivez votre prénom et nom</label><input id="ptAutre" list="ptNomsL" autocomplete="off" maxlength="80"><datalist id="ptNomsL">' +
      noms.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist></div>';
    if (PT.oubli) h += '<div class="wait">Pointage oublié (3 derniers jours) : choisissez votre nom, puis l\'arrivée ou le départ oublié. Il faut quand même un selfie maintenant, et la direction confirmera. <a href="#" onclick="PT.oubli=false;ecranPointage();return false">Annuler</a></div>' +
      '<div class="ptCarteB"><button class="ptBtn ptArr" onclick="ptCommencer(\'entree\')">▶ ARRIVÉE<br><small>oubliée</small></button><button class="ptBtn ptDep" onclick="ptCommencer(\'sortie\')">■ DÉPART<br><small>oublié</small></button></div>';
    else h += '<div class="ptCarteB"><button class="ptBtn ptArr" onclick="ptCommencer(\'entree\')">▶ ARRIVÉE</button><button class="ptBtn ptDep" onclick="ptCommencer(\'sortie\')">■ DÉPART</button></div>' +
      '<p class="mut">Touchez Arrivée ou Départ, puis prenez un selfie (votre visage, maintenant). L\'heure et la position du téléphone sont notées. ' +
      'Vous avez oublié de pointer ? <a href="#" onclick="ptOubli();return false">Rattraper un pointage oublié</a>.</p>';
    h += '<h2>Au travail maintenant</h2>' + (q.presents.length ? '<div class="note">' + q.presents.map(function (r) { return '🟢 ' + esc(r.employe) + ' — depuis ' + esc(r.heure); }).join('<br>') + '</div>' : '<p class="mut">Personne.</p>');
    if (q.tout.length) h += '<h2>Aujourd\'hui</h2><table>' + q.tout.slice().reverse().map(function (r) {
      var st = r.statut === 'attente' ? '⏳' : r.statut === 'à confirmer' ? '<span style="color:var(--warn)">à confirmer</span>' : r.statut === 'refusé' ? '<span style="color:var(--bad)">refusé</span>' + (r.note ? '<br><span class="mut">' + esc(r.note) + '</span>' : '') : '<span style="color:var(--ok)">✓</span>';
      return '<tr><td>' + esc(r.heure) + '</td><td>' + (r.sens === 'entree' ? '🟢 arrivée' : '🔴 départ') + '</td><td>' + esc(r.employe) + '</td><td class="n">' + st + '</td></tr>';
    }).join('') + '</table><p class="mut">✓ reçu par le bureau · ⏳ sur le téléphone, en attente de signal · à confirmer : la direction doit regarder la raison · refusé : ne compte pas dans les heures</p>';
    view(h, '<button class="sec" onclick="ptRetour()">← Retour</button><button class="sec" onclick="ptEnvoyer().then(function(){fond(\'pointage\',ecranPointage)})">🔄 Envoyer</button>', 'pointage');
  });
}
function ptNomChange() { var v = $('ptEmp').value; PT.autre = v === '@autre'; PT.sel = PT.autre ? '' : v; $('ptAutreB').classList.toggle('hidden', !PT.autre); }
function ptNomChoisi() {
  var v = $('ptEmp') ? $('ptEmp').value : '';
  if (v.indexOf('@nom:') === 0) return { id: '', nom: v.slice(5) };
  if (v === '@autre') {
    var n = String($('ptAutre').value || '').replace(/\s+/g, ' ').trim();
    if (n.length < 3 || n.indexOf(' ') < 0) { alerte('Écrivez votre prénom et votre nom.'); return null; }
    return { id: '', nom: n };
  }
  var e = ((ptInfo() || {}).employes || []).filter(function (x) { return x.id === v; })[0];
  if (!e) { alerte('Choisissez votre nom dans la liste.'); return null; }
  return { id: e.id, nom: e.nom };
}
function ptCommencer(sens) {
  var e = ptNomChoisi(); if (!e) return;
  PT.msg = '';
  var oubli = !!PT.oubli;
  ptMiens().catch(function () { return []; }).then(function (l) {
    if (!oubli) {   // même sens deux fois de suite : on demande si c'est voulu (ex. départ sans arrivée)
      var der = ptQui(l).dernier[e.id || e.nom.toLowerCase()];
      if (sens === 'entree' && der && der.sens === 'entree' && !confirm(e.nom + ' a déjà pointé son arrivée à ' + der.heure + ' sans départ. Pointer une nouvelle arrivée quand même ?')) return;
      if (sens === 'sortie' && (!der || der.sens !== 'entree') && !confirm('Aucune arrivée de ' + e.nom + ' aujourd\'hui sur ce téléphone. Pointer le départ quand même ? (Pour une arrivée oubliée, utilisez « Rattraper un pointage oublié ».)')) return;
    }
    PT.att = { employe_id: e.id, employe: e.nom, sens: sens, oubli: oubli, gps: null, gpsFini: false };
    if (!e.id) { var n = CFG.get('ptNoms', []) || []; if (n.indexOf(e.nom) < 0) { n.unshift(e.nom); CFG.set('ptNoms', n.slice(0, 30)); } }
    var a = PT.att;
    ptPosition().then(function (g) { a.gps = g; a.gpsFini = true; if (PT.att === a && a.photo && S.ecran === 'ptAttente') ptSuite(); });
    if (oubli) return ptEcranOubli();
    ptSelfie(ptImage);
  });
}
function ptImage(url) {
  var a = PT.att; if (!a) return ecranPointage();
  var ms = Date.now(), jh = phJourHeure(ms), img = new Image();
  img.onload = function () {
    var k = Math.min(1, 900 / Math.max(img.width, img.height));
    var cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    var c = cv.getContext('2d'); c.drawImage(img, 0, 0, cv.width, cv.height); try { URL.revokeObjectURL(url); } catch (e) { }
    view('<h1>🕘 Pointage</h1><div class="note">🙂 Vérification du visage…</div>', '', 'ptAttente');
    ptVisage(cv).then(function (v) { if (PT.att === a) ptApresVisage(a, cv, c, ms, jh, v); });
  };
  img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) { } alerte('Photo illisible. Reprenez-la.'); };
  img.src = url;
}
/* m1.66 : le selfie doit montrer un visage. Sans visage : on redemande ; après 2 essais, l'employé peut continuer avec une raison
   (la direction confirmera). Si la vérification n'a pas pu se faire (téléphone trop ancien…), on n'empêche jamais le pointage. */
function ptApresVisage(a, cv, c, ms, jh, v) {
  if (v === 'non') {
    a.essaisVisage = (a.essaisVisage || 0) + 1;
    if (!a.forcerVisage) {
      view('<h1>🕘 Pointage</h1><img class="prev" src="' + cv.toDataURL('image/jpeg', 0.5) + '"><div class="err">Aucun visage n\'est visible sur ce selfie. Reprenez-le en tenant le téléphone devant votre visage, avec assez de lumière.</div>',
        '<button class="sec" onclick="PT.att=null;ecranPointage()">Annuler</button>' + (a.essaisVisage >= 2 ? '<button class="sec" onclick="ptForcerVisage()">Continuer quand même</button>' : '') +
        '<button onclick="ptSelfie(ptImage)">📷 Reprendre</button>', 'ptVisage');
      PT.cv = { cv: cv, c: c, ms: ms, jh: jh };
      return;
    }
  }
  a.visage = v;
  var fs = phTaille(cv), fs2 = Math.round(fs * 0.7), l2 = a.employe + ' · ' + (a.sens === 'entree' ? 'ARRIVÉE' : 'DÉPART') + (a.oubli ? ' (oubli)' : '');
    c.font = 'bold ' + fs + 'px sans-serif'; var w1 = c.measureText(jh.txt).width;
    c.font = 'bold ' + fs2 + 'px sans-serif'; var w2 = c.measureText(l2).width, ht = fs * 1.25 + fs2 * 1.7;
    c.fillStyle = 'rgba(0,0,0,.5)'; c.fillRect(0, cv.height - ht, Math.min(cv.width, Math.max(w1, w2) + fs), ht);
    c.fillStyle = '#ffd400'; c.font = 'bold ' + fs + 'px sans-serif'; c.fillText(jh.txt, fs / 2, cv.height - fs2 * 1.7 - fs * 0.2);
    c.fillStyle = '#fff'; c.font = 'bold ' + fs2 + 'px sans-serif'; c.fillText(l2, fs / 2, cv.height - fs2 * 0.55);
    a.photo = cv.toDataURL('image/jpeg', 0.6); a.pris_ms = ms; a.date = jh.date; a.heure = jh.txt.slice(-5);
    if (a.gpsFini) ptSuite();
    else view('<h1>🕘 Pointage</h1><img class="prev" src="' + a.photo + '"><div class="note">📍 Recherche de la position du téléphone… (20 secondes au plus)</div>', '<button class="sec" onclick="ptSansAttendre()">Continuer sans attendre</button>', 'ptAttente');
}
function ptForcerVisage() { var a = PT.att, x = PT.cv; if (!a || !x) return ecranPointage(); a.forcerVisage = true; ptApresVisage(a, x.cv, x.c, x.ms, x.jh, 'non'); }
var PTV = { charge: null };
function ptVisageCharger() {
  if (PTV.charge) return PTV.charge;
  PTV.charge = new Promise(function (res, rej) {
    if (window.faceapi) return res();
    var s = document.createElement('script'); s.src = 'lib/visage/face-api.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s);
  }).then(function () { return window.faceapi.nets.tinyFaceDetector.isLoaded ? null : window.faceapi.nets.tinyFaceDetector.loadFromUri('lib/visage'); })
    .catch(function (e) { PTV.charge = null; throw e; });
  return PTV.charge;
}
function ptVisage(cv) {   // 'oui' | 'non' | '?' (pas pu vérifier : on laisse passer)
  var delai = new Promise(function (res) { setTimeout(function () { res('?'); }, 10000); });
  var essai = ptVisageCharger().then(function () {
    return window.faceapi.detectSingleFace(cv, new window.faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 }));
  }).then(function (d) { return d ? 'oui' : 'non'; }, function () { return '?'; });
  return Promise.race([essai, delai]);
}
function ptSansAttendre() { var a = PT.att; if (!a) return ecranPointage(); a.gpsFini = true; ptSuite(); }
function ptSuite() {
  var a = PT.att; if (!a || !a.photo) return ecranPointage();
  var cl = ptClasse(a.gps); a.classe = cl;
  if (a.oubli && a.motif) return ptGarder();   // la raison de l'oubli est déjà écrite
  if (cl.gps === 'hors' || cl.gps === 'absent' || a.visage === 'non') return ptEcranRaison();
  ptGarder();
}
function ptEcranRaison() {
  var a = PT.att, cl = a.classe || {};
  var pourquoi = a.oubli ? 'Pointage oublié : la direction doit le confirmer.'
    : a.visage === 'non' && cl.gps !== 'hors' && cl.gps !== 'absent' ? 'Aucun visage n\'a été détecté sur le selfie : la direction doit confirmer ce pointage.'
    : cl.gps === 'hors' ? 'Le téléphone semble être à ' + cl.distance + ' m de la station (plus de ' + ((ptInfo() || {}).rayon || 100) + ' m).'
    : 'Le téléphone n\'a pas donné sa position (GPS éteint ou pas de signal GPS).';
  view('<h1>🕘 Pointage — ' + (a.sens === 'entree' ? 'arrivée' : 'départ') + '</h1><img class="prev" src="' + a.photo + '"><div class="wait">' + esc(pourquoi) + '</div>' +
    '<label for="ptMotif">Raison (obligatoire)</label><input id="ptMotif" autocomplete="off" maxlength="300" placeholder="expliquez en quelques mots">' +
    (cl.gps === 'absent' && !a.oubli ? '<p class="mut">Vous pouvez aussi allumer la localisation, sortir dehors, puis <a href="#" onclick="ptReessayerGps();return false">réessayer la position</a>.</p>' : '') +
    '<p class="mut">La direction verra la raison et confirmera ou refusera ce pointage.</p>',
    '<button class="sec" onclick="PT.att=null;ecranPointage()">Annuler</button><button onclick="ptValiderRaison()">Enregistrer</button>', 'ptRaison');
}
function ptReessayerGps() {
  var a = PT.att; if (!a) return;
  view('<h1>🕘 Pointage</h1><div class="note">📍 Recherche de la position…</div>', '', 'ptAttente');
  ptPosition().then(function (g) { if (PT.att !== a) return; a.gps = g; ptSuite(); });
}
function ptValiderRaison() {
  var a = PT.att; if (!a) return;
  var m = String($('ptMotif').value || '').replace(/\s+/g, ' ').trim();
  if (m.length < 5) return alerte('Écrivez la raison en quelques mots.');
  a.motif = m; ptGarder();
}
/* ---------- Pointage oublié ---------- */
function ptOubli() { PT.oubli = true; ecranPointage(); }
function ptEcranOubli() {
  var a = PT.att, j = phJourHeure(Date.now()), min = phJourHeure(Date.now() - 3 * 864e5).date;
  view('<h1>🕘 ' + (a.sens === 'entree' ? 'Arrivée' : 'Départ') + ' oublié(e)</h1><div class="sub">' + esc(a.employe) + '</div>' +
    '<label for="ptJour">Jour</label><input type="date" id="ptJour" value="' + j.date + '" min="' + min + '" max="' + j.date + '">' +
    '<label for="ptHeure">Vraie heure ' + (a.sens === 'entree' ? 'd\'arrivée' : 'de départ') + '</label><input type="time" id="ptHeure">' +
    '<label for="ptMotif">Pourquoi le pointage a été oublié (obligatoire)</label><input id="ptMotif" autocomplete="off" maxlength="300">' +
    '<p class="mut">Ensuite, prenez un selfie maintenant.</p>',
    '<button class="sec" onclick="PT.att=null;ecranPointage()">Annuler</button><button onclick="ptOubliSuite()">📷 Selfie</button>', 'ptOubli');
}
function ptOubliSuite() {
  var a = PT.att; if (!a) return;
  var d = $('ptJour').value, hh = $('ptHeure').value, m = String($('ptMotif').value || '').replace(/\s+/g, ' ').trim(), j = phJourHeure(Date.now());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return alerte('Choisissez le jour.');
  if (!/^\d{2}:\d{2}$/.test(hh)) return alerte('Écrivez la vraie heure.');
  if (d + ' ' + hh > j.date + ' ' + j.txt.slice(-5)) return alerte('L\'heure ne peut pas être après maintenant.');
  if (m.length < 5) return alerte('Écrivez pourquoi le pointage a été oublié.');
  a.heure_declaree = d + ' ' + hh; a.motif = m;
  ptSelfie(function (url) { ptImage(url); });
}
/* ---------- File d'envoi ---------- */
function ptGarder() {
  var a = PT.att; if (!a) return;
  var r = { cid: 'T' + a.pris_ms.toString(36) + Math.random().toString(36).slice(2, 8), genre: 'pointage', type: 'POINTAGE', station: ptLieu(), pris_ms: a.pris_ms,
    date: a.oubli ? a.heure_declaree.slice(0, 10) : a.date, heure: a.oubli ? a.heure_declaree.slice(11, 16) : a.heure, statut: 'attente',
    employe_id: a.employe_id, employe: a.employe, sens: a.sens, oubli: a.oubli, heure_declaree: a.heure_declaree || '', motif: a.motif || '',
    visage: a.visage || '?', lat: a.gps ? a.gps.lat : '', lon: a.gps ? a.gps.lon : '', precision: a.gps ? a.gps.acc : '', photo: a.photo };
  var cl = a.classe || {};
  ptx('readwrite', function (s) { s.put(r); }).then(function () {
    PT.att = null; PT.oubli = false; PT.sel = ''; PT.autre = false;   // le suivant choisit son propre nom
    var t = (a.sens === 'entree' ? 'Arrivée' : 'Départ') + ' de ' + a.employe + ' enregistré(e) à ' + r.heure + '.' +
      (a.oubli || cl.gps === 'hors' || cl.gps === 'absent' ? ' La direction va confirmer.' : cl.gps === 'imprecis' ? ' Position imprécise (signal GPS faible).' : '');
    ecranPointage(t); ptEnvoyer();
  }, function () { ecranPointage('', 'Impossible de garder le pointage sur le téléphone (mémoire pleine ?). Recommencez.'); });
}
function ptVu(cid) { phTous().then(function (l) { var r = l.filter(function (x) { return x.cid === cid; })[0]; if (!r) return; r.vu = true; return ptx('readwrite', function (s) { s.put(r); }); }).then(function () { ecranPointage(); }); }
function ptEnvoyer() {
  if (PT.envoi || !ptPossible()) return Promise.resolve();
  PT.envoi = true;
  return ptMiens().then(function (l) {
    var file = l.filter(function (r) { return r.statut === 'attente'; }).sort(function (a, b) { return a.pris_ms - b.pris_ms; }), i = 0;
    function suivant() {
      if (i >= file.length) return;
      var r = file[i++];
      return apiFile(ptCorps(r), r.cid).then(function (x) {
        r.statut = 'envoye'; r.srv = (x && x.statut) || 'ok'; delete r.photo;
        var inf = ptInfo(); if (inf && inf.aujourdhui && inf.date === r.date) inf.aujourdhui.push({ cid: r.cid, employe_id: r.employe_id, employe: r.employe, sens: r.sens, heure: r.heure, statut: r.srv });
      }, function (e) {
        if (!e || e.reseau || e.code === 'SERVEUR' || e.code === 'NON_ENREGISTRE' || e.code === 'DESACTIVE') throw e;
        if (/Action inconnue/.test(e.erreur || '')) throw e;   // bureau pas encore mis à jour (m1.64) : on garde et on réessaiera
        r.statut = 'rejete'; r.erreur = e.erreur || 'Refusé.'; r.vu = false; delete r.photo;
      }).then(function () { return ptx('readwrite', function (s) { s.put(r); }); }).then(suivant);
    }
    return suivant();
  }).catch(function () { }).then(function () {
    PT.envoi = false; fondAligner();
    ptStatuts(false).then(function (ch) { if (ch) fond('pointage', ecranPointage); });   // m1.69 : refus du bureau
    fond('pointage', ecranPointage);
    return ptMiens().then(function (l) {   // 3 jours d'historique sur le téléphone (les selfies sont au bureau)
      var lim = Date.now() - 3 * 864e5, vieux = l.filter(function (r) { return r.pris_ms < lim && r.statut !== 'attente'; });
      if (vieux.length) return ptx('readwrite', function (s) { vieux.forEach(function (r) { s.delete(r.cid); }); });
    }).catch(function () { });
  });
}

/* ======================= Tableau de bord : onglet « 🕘 Pointage » ======================= */
var PTB = { du: '', au: '', lieu: '', d: null, vue: 'fiche' };
function ongletPointage(msg) {
  charge();
  call('pointage', { du: PTB.du, au: PTB.au, lieu: PTB.lieu }).then(function (d) { PTB.d = d; PTB.du = d.du; PTB.au = d.au; ptbRendre(msg); }).catch(errTab);
}
function ptbFiltrer() { PTB.du = $('ptbDu').value; PTB.au = $('ptbAu').value; PTB.lieu = $('ptbLieu').value; ongletPointage(); }
function ptbVue(v) { PTB.vue = v; ptbRendre(); }
function ptbRendre(msg) {
  var d = PTB.d, dir = D.utilisateur.role === 'management', h = entete();
  if (msg) h += '<div class="okb">' + esc(msg) + '</div>';
  h += '<h2>🕘 Pointage des employés</h2><div class="row" style="gap:8px;flex-wrap:wrap"><div><label>Du</label><input type="date" id="ptbDu" value="' + d.du + '"></div><div><label>Au</label><input type="date" id="ptbAu" value="' + d.au + '"></div>' +
    '<div><label>Lieu</label><select id="ptbLieu"><option value="">Tous</option>' + d.choix_lieux.map(function (x) { return '<option value="' + esc(x.code) + '"' + (PTB.lieu === x.code ? ' selected' : '') + '>' + esc(x.nom) + '</option>'; }).join('') + '</select></div>' +
    '<div><label>&nbsp;</label><button class="sec" onclick="ptbFiltrer()">Voir</button></div></div>';
  if (d.a_confirmer.length) h += '<div class="wait">⚠️ ' + d.a_confirmer.length + ' pointage(s) à confirmer.' + (PTB.vue !== 'confirmer' ? ' <a href="#" onclick="ptbVue(\'confirmer\');return false">Voir</a>' : '') + '</div>';
  if (d.sans_position.length) h += '<div class="note">📍 Position pas encore enregistrée : ' + d.sans_position.map(function (s) { return esc(s.nom); }).join(', ') + '. Tant qu\'elle manque, la distance n\'est pas contrôlée. <a href="#" onclick="ptbVue(\'lieux\');return false">Régler</a></div>';
  h += '<div class="tabs">' + [['fiche', 'Fiche de présence'], ['confirmer', 'À confirmer (' + d.a_confirmer.length + ')'], ['tous', 'Tous les pointages'], ['lieux', '📍 Positions']].map(function (t) {
    return '<button class="' + (PTB.vue === t[0] ? '' : 'sec') + '" onclick="ptbVue(\'' + t[0] + '\')">' + t[1] + '</button>'; }).join('') + '</div>';
  if (PTB.vue === 'fiche') {
    h += d.fiche.length ? '<table><tr><th>Jour</th><th>Lieu</th><th>Employé</th><th>Arrivée</th><th>Départ</th><th class="n">Heures</th><th>À voir</th></tr>' + d.fiche.map(function (j, k) {
      return '<tr><td>' + dfr(j.date).slice(0, 5) + '</td><td>' + esc(j.lieu_nom) + '</td><td>' + esc(j.employe) + (j.employe_id ? '' : ' <span class="mut">(hors RH)</span>' + (dir ? ' <button class="sec" style="padding:2px 8px" onclick="ptbRh(' + k + ')">➕ RH</button>' : '')) + '</td><td>' + esc(j.arrivee || '—') + '</td><td>' + esc(j.depart || '—') + '</td><td class="n">' + (j.heures ? fmt(j.heures) : '—') + '</td><td>' +
        (j.alertes.length ? '<span style="color:var(--warn)">' + esc(j.alertes.join(', ')) + '</span>' : '<span style="color:var(--ok)">✓</span>') + '</td></tr>';
    }).join('') + '</table><p class="mut">Heures = total des périodes arrivée → départ. Les pointages refusés ne comptent pas.</p>' : '<p class="mut">Aucun pointage pour ces jours.</p>';
  } else if (PTB.vue === 'confirmer' || PTB.vue === 'tous') {
    var l = PTB.vue === 'confirmer' ? d.a_confirmer : d.pointages;
    h += l.length ? l.map(function (r, i) { return ptbCarte(r, i, dir); }).join('') : '<p class="mut">' + (PTB.vue === 'confirmer' ? 'Rien à confirmer.' : 'Aucun pointage pour ces jours.') + '</p>';
  } else {
    h += '<p class="mut">Un pointage est « sur place » à ' + d.rayon + ' m ou moins de la position enregistrée de la station. Le plus simple : enregistrer la position d\'un pointage fait à la station avec un bon signal GPS.</p>';
    h += d.sans_position.map(function (s) {
      var p = s.proposition;
      return '<div class="card"><b>' + esc(s.nom) + '</b> — <span style="color:var(--warn)">pas de position</span>' +
        (p ? '<div class="mut">Proposition : pointage de ' + esc(p.employe) + ' le ' + dfr(p.date).slice(0, 5) + ' à ' + esc(p.heure) + ' (précision ' + esc(p.precision) + ' m) — <a href="https://maps.google.com/?q=' + esc(p.lat) + ',' + esc(p.lon) + '" target="_blank">voir sur la carte</a></div>' +
          (dir ? '<button style="margin-top:6px" onclick="ptbLieu(\'' + esc(s.lieu) + '\',\'' + esc(p.cid) + '\')">Enregistrer cette position</button>' : '') : '<div class="mut">Pas encore de pointage assez précis à cette station.</div>') +
        (dir ? ' <button class="sec" style="margin-top:6px" onclick="ptbLieuMain(\'' + esc(s.lieu) + '\')">Écrire les coordonnées</button>' : '') + '</div>';
    }).join('') + d.lieux.map(function (x) {
      return '<div class="card"><b>' + esc(x.nom) + '</b> — <a href="https://maps.google.com/?q=' + x.lat + ',' + x.lon + '" target="_blank">' + x.lat + ', ' + x.lon + '</a><div class="mut">Réglée par ' + esc(x.regle_par) + ' le ' + esc(x.regle_le) + '</div>' +
        (dir ? '<button class="sec" style="margin-top:6px" onclick="ptbLieuMain(\'' + esc(x.lieu) + '\')">Changer</button>' : '') + '</div>';
    }).join('');
  }
  view(h, '<button class="sec" onclick="ongletPointage()">🔄 Actualiser</button>');
}
function ptbCarte(r, i, dir) {
  var col = r.statut === 'à confirmer' ? 'var(--warn)' : r.statut === 'refusé' ? 'var(--bad)' : 'var(--ok)';
  return '<div class="card"><div class="row"><div><b>' + esc(r.employe) + '</b> — ' + (r.sens === 'entree' ? '🟢 arrivée' : '🔴 départ') + ' ' + dfr(r.date).slice(0, 5) + ' à ' + esc(r.heure) +
    '<div class="mut">' + esc(r.lieu_nom) + ' · ' + esc(r.gps_lib) + (r.distance !== '' ? ' (' + esc(r.distance) + ' m)' : '') + (r.precision ? ' · précision ' + esc(r.precision) + ' m' : '') +
    (r.lat ? ' · <a href="https://maps.google.com/?q=' + esc(r.lat) + ',' + esc(r.lon) + '" target="_blank">carte</a>' : '') + '</div>' +
    (r.oubli ? '<div class="mut">Pointage oublié, fait le ' + esc(r.pris_le) + '</div>' : '') +
    (r.visage === 'non' ? '<div style="color:var(--warn)">⚠️ Aucun visage détecté sur le selfie</div>' : '') +
    (r.motif ? '<div>Raison : <b>' + esc(r.motif) + '</b></div>' : '') + (r.note ? '<div class="mut">' + esc(r.note) + '</div>' : '') +
    (r.decide_par ? '<div class="mut">' + esc(r.statut) + ' par ' + esc(r.decide_par) + ' le ' + esc(r.decide_le) + (r.decision_note ? ' : ' + esc(r.decision_note) : '') + '</div>' : '') + '</div>' +
    '<div style="text-align:right"><b style="color:' + col + '">' + esc(r.statut) + '</b></div></div>' +
    '<button class="sec" style="padding:6px 10px;margin-top:6px" onclick="ptbPhoto(\'' + esc(r.cid) + '\',' + i + ',' + (dir && r.employe_id ? 1 : 0) + ')">Voir le selfie</button>' +
    (dir && r.statut === 'à confirmer' ? ' <button style="padding:6px 10px;margin-top:6px" onclick="ptbDecider(\'' + esc(r.cid) + '\',\'confirmé\')">✓ Confirmer</button> <button class="sec" style="padding:6px 10px;margin-top:6px" onclick="ptbDecider(\'' + esc(r.cid) + '\',\'refusé\')">✗ Refuser</button>' : '') +
    '<div id="ptbv' + i + '"></div></div>';
}
function ptbRh(k) {   // m1.65 : un nom écrit à la main devient une fiche RH, ses pointages y sont rattachés
  var j = PTB.d.fiche[k]; if (!j) return;
  if (!confirm('Ajouter « ' + j.employe + ' » aux RH, affecté(e) à ' + j.lieu_nom + ' ?\nSes pointages déjà faits seront rattachés à cette fiche. Vous pourrez compléter la fiche dans 👥 RH.')) return;
  charge();
  call('pointageRh', { employe: j.employe, affectation: j.lieu, du: PTB.du, au: PTB.au, lieu_filtre: PTB.lieu }).then(function (d) { PTB.d = d; ptbRendre(d.rh_msg || 'Ajouté aux RH.'); }).catch(errTab);
}
function ptbPhoto(cid, i, peutRef) {   // m1.66 : selfie, photo de référence et 3 selfies précédents, côte à côte
  var c = $('ptbv' + i); if (!c) return;
  if (c.innerHTML) { c.innerHTML = ''; return; }
  c.innerHTML = '<p class="mut">Chargement des photos…</p>';
  var case_ = function (src, titre) { return '<div style="flex:1 1 30%;min-width:96px"><div class="mut" style="font-size:12px">' + titre + '</div>' + (src ? '<img class="photo" style="width:100%" src="' + src + '" alt="">' : '<div class="note" style="font-size:12px">—</div>') + '</div>'; };
  call('pointagePhoto', { cid: cid }).then(function (d) {
    var h = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">' + case_(d.photo, 'Ce pointage') +
      case_(d.reference && d.reference.photo, d.reference ? 'Référence' + (d.reference.meme ? ' (ce selfie)' : '') : 'Pas de photo de référence') + '</div>';
    if (d.precedents.length) h += '<div class="mut" style="margin-top:6px;font-size:12px">Selfies précédents</div><div style="display:flex;gap:6px;flex-wrap:wrap">' +
      d.precedents.map(function (x) { return case_(x.photo, dfr(x.date).slice(0, 5) + ' ' + esc(x.heure)); }).join('') + '</div>';
    if (peutRef && !(d.reference && d.reference.meme)) h += '<button class="sec" style="padding:6px 10px;margin-top:6px" onclick="ptbReference(\'' + esc(cid) + '\',' + i + ')">⭐ Utiliser ce selfie comme photo de référence</button>';
    c.innerHTML = h;
  }, function (e) { c.innerHTML = '<div class="err">' + esc(e.reseau ? 'Pas de connexion.' : e.erreur) + '</div>'; });
}
function ptbReference(cid, i) {
  if (!confirm('Ce selfie devient la photo de référence de cet employé. On le comparera à ses prochains pointages. Continuer ?')) return;
  call('pointageReference', { cid: cid }).then(function (d) {
    var c = $('ptbv' + i); if (c) c.innerHTML = '';
    ptbPhoto(cid, i, 1); toast('Photo de référence enregistrée pour ' + d.employe + '.');
  }, function (e) { alerte(e.reseau ? 'Pas de connexion.' : e.erreur); });
}
function ptbDecider(cid, dec) {
  var note = '';
  if (dec === 'refusé') { note = prompt('Pourquoi refuser ce pointage ?') || ''; if (note.trim().length < 3) return; }
  charge();
  call('pointageDecider', { cid: cid, decision: dec, note: note, du: PTB.du, au: PTB.au, lieu: PTB.lieu }).then(function (d) { PTB.d = d; ptbRendre(dec === 'confirmé' ? 'Pointage confirmé.' : 'Pointage refusé.'); }).catch(errTab);
}
function ptbLieu(lieu, cid) {
  if (!confirm('Enregistrer cette position comme celle de la station ? Les prochains pointages seront contrôlés à ' + PTB.d.rayon + ' m autour.')) return;
  charge();
  call('pointageLieu', { lieu: lieu, cid: cid, du: PTB.du, au: PTB.au, lieu_filtre: PTB.lieu }).then(function (d) { PTB.d = d; ptbRendre('Position enregistrée.'); }).catch(errTab);
}
function ptbLieuMain(lieu) {
  var v = prompt('Coordonnées de la station (latitude, longitude), par exemple 18.5392, -72.3364.\nDans Google Maps : appui long sur la station, puis copiez les chiffres.');
  if (!v) return;
  var m = String(v).match(/(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)/);
  if (!m) return alerte('Coordonnées illisibles. Exemple : 18.5392, -72.3364');
  charge();
  call('pointageLieu', { lieu: lieu, lat: m[1], lon: m[2], du: PTB.du, au: PTB.au, lieu_filtre: PTB.lieu }).then(function (d) { PTB.d = d; ptbRendre('Position enregistrée.'); }).catch(errTab);
}
