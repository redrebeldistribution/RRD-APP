/* ======================= Objectif du jour (application 1.44.0, serveur m1.52, 30/11/2026) =======================
 * Décision du propriétaire : la station voit seulement l'objectif du jour et ce qui manque — jamais l'objectif du mois (secret d'affaires).
 * Le bureau calcule le chiffre du jour (rythme de la semaine, défi, petit écart quotidien) ; le téléphone ne reçoit que ce chiffre.
 * La direction règle l'objectif réel du mois et le défi dans l'onglet « 🎯 Objectifs » ; la comptabilité voit sans changer. */
function objCarte() {
  var o = S.init && S.init.objectif;
  if (!o || o.date !== dateRapport() || !(o.cible > 0)) return '';
  // 1.44.1 : les ventes de la caisse comptent ; celles de ce téléphone pas encore reçues par le bureau s'ajoutent tout de suite (même hors ligne)
  var vendu = Number(o.vendu) || 0, source = o.source, heure = o.heure;
  if (o.autre !== undefined && typeof venteOn === 'function' && venteOn() && typeof vtDuJour === 'function') {
    var j = vtDuJour(VT.liste || [], o.date), vu = {}, caisse = Number(o.caisse) || 0;
    (o.cids || []).forEach(function (c) { vu[c] = true; });
    j.ventes.forEach(function (r) { var g = Number(r.gallons) || 0; if (!vu[r.cid] && !j.signalees[r.cid]) caisse += g; else if (vu[r.cid] && j.signalees[r.cid]) caisse -= g; });
    var autre = Number(o.autre) || 0;
    if (caisse > autre) { vendu = Math.round(caisse); source = 'caisse'; heure = ''; } else { vendu = autre; source = o.autre_source; heure = o.autre_heure; }
  }
  var manque = Math.max(0, o.cible - vendu), ok = vendu >= o.cible, pct = Math.min(100, Math.round(vendu / o.cible * 100));
  var src = source === 'caisse' ? 'd\'après la caisse' : source === 'compteur' ? 'd\'après le compteur' + (heure ? ' de ' + esc(heure) : '') : source === 'rapport' ? 'd\'après le rapport' : 'pas encore de chiffre aujourd\'hui (vente, photo du compteur ou rapport)';
  return '<div class="card" style="margin:10px 0"><div class="row"><div><b>🎯 Objectif du jour : ' + fmt(o.cible) + ' gal</b><div class="mut">Vendu : ' + fmt(vendu) + ' gal · ' + src + '</div></div>' +
    '<div style="text-align:right">' + (ok ? '<b style="color:var(--ok)">Atteint ✓</b>' : '<b>Il manque ' + fmt(manque) + ' gal</b>') + '</div></div>' +
    '<div style="background:var(--sec);border-radius:6px;height:10px;margin-top:8px;overflow:hidden"><div style="height:10px;width:' + pct + '%;background:' + (ok ? 'var(--ok)' : 'var(--warn)') + '"></div></div></div>';
}

/* ---------- Tableau de bord : onglet « 🎯 Objectifs » ---------- */
var OBJ = { mois: '', d: null, voir: '' };
function ongletObjectifs(mois) {
  if (mois) OBJ.mois = mois;
  charge();
  call('objectifs', { mois: OBJ.mois }).then(function (d) { OBJ.d = d; OBJ.mois = d.mois; rendreObjectifs(); }).catch(errTab);
}
function objMoisPlus(m, n) { var p = m.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)); return d.toISOString().slice(0, 7); }
function rendreObjectifs(msg) {
  var d = OBJ.d, g = D.utilisateur.role === 'management', h = entete(), auj = d.aujourdhui, courant = d.mois === auj.slice(0, 7);
  var NOMS_MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  var nomMois = function (m) { return NOMS_MOIS[Number(m.slice(5, 7)) - 1] + ' ' + m.slice(0, 4); };
  if (msg) h += '<div class="okb">' + esc(msg) + '</div>';
  h += '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><button class="sec" onclick="ongletObjectifs(\'' + objMoisPlus(d.mois, -1) + '\')">◀</button><b style="flex:1;text-align:center">' + esc(nomMois(d.mois)) + '</b><button class="sec" onclick="ongletObjectifs(\'' + objMoisPlus(d.mois, 1) + '\')">▶</button></div>';
  h += '<div class="note">Les stations voient seulement l\'objectif du jour et ce qui manque, jamais l\'objectif du mois. Le chiffre du jour suit le rythme habituel de la station selon le jour de la semaine, avec le défi en plus et un petit écart de quelques gallons chaque jour. ' +
    (courant ? 'Repère : ' + d.jours_ecoules + ' jour(s) écoulé(s) sur ' + d.jours + '.' : '') + '</div>';
  var lignes = d.stations.filter(function (s) { return s.reglage || g; });
  if (!lignes.length) h += '<div class="note">Aucun objectif pour ce mois.</div>';
  var totO = 0, totV = 0, totA = 0;
  lignes.forEach(function (s) {
    var r = s.reglage;
    h += '<div class="card"><div class="row"><div><b>' + esc(s.nom) + '</b>' + (r && r.reporte ? ' <span class="badge">repris de ' + esc(r.mois_regle) + '</span>' : '') + '</div>';
    if (!r) { h += '<div class="mut">Pas d\'objectif</div></div>'; }
    else {
      totO += r.objectif; totV += s.vendu_mois || 0; totA += s.attendu_a_date || 0;
      var p = Math.min(100, (s.vendu_mois || 0) / r.objectif * 100), rep = courant ? Math.min(100, (s.attendu_a_date || 0) / r.objectif * 100) : 100;
      var coul = !courant ? (p >= 100 ? 'var(--ok)' : 'var(--bad)') : (s.vendu_mois >= s.attendu_a_date ? 'var(--ok)' : s.vendu_mois >= s.attendu_a_date * 0.85 ? 'var(--warn)' : 'var(--bad)');
      h += '<div style="text-align:right"><b>' + fmt(s.vendu_mois) + '</b> / ' + fmt(r.objectif) + ' gal</div></div>' +
        '<div style="position:relative;background:var(--sec);border-radius:6px;height:10px;margin:8px 0;overflow:hidden"><div style="height:10px;width:' + p.toFixed(1) + '%;background:' + coul + '"></div>' +
        (courant ? '<div style="position:absolute;top:0;left:' + rep.toFixed(1) + '%;width:2px;height:10px;background:var(--txt,#000)"></div>' : '') + '</div>' +
        '<div class="mut">' + (courant ? 'Attendu à ce jour : ' + fmt(s.attendu_a_date) + ' gal · ' : '') + 'défi ' + fmt(r.defi) + ' %' +
        (s.aujourdhui ? ' · aujourd\'hui : ' + fmt(s.aujourdhui.vendu) + ' / ' + fmt(s.aujourdhui.cible) + ' gal' + (s.aujourdhui.source === 'compteur' ? ' (compteur ' + esc(s.aujourdhui.heure) + ')' : '') : '') + '</div>' +
        '<div class="mut">Source : ' + esc(r.source || '') + (r.modifie_le ? ' · ' + esc(r.modifie_le) : '') + '</div>';
      h += '<a href="#" onclick="OBJ.voir=OBJ.voir===\'' + esc(s.code) + '\'?\'\':\'' + esc(s.code) + '\';rendreObjectifs();return false">' + (OBJ.voir === s.code ? 'Cacher' : 'Voir') + ' les objectifs du jour envoyés</a>';
      if (OBJ.voir === s.code) h += '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px">' + (s.cibles || []).map(function (c) {
        var jj = c.date.slice(8, 10) + '/' + c.date.slice(5, 7), now = c.date === auj;
        return '<span class="badge' + (now ? ' b-warn' : '') + '" style="font-weight:400">' + jj + ' : ' + fmt(c.cible) + '</span>';
      }).join('') + '</div>';
    }
    if (g) h += '<div class="row" style="margin-top:8px;align-items:flex-end"><div><label>Objectif réel du mois (gal)</label><input id="oo_' + esc(s.code) + '" inputmode="numeric" value="' + (r ? r.objectif : '') + '"></div>' +
      '<div style="flex:none;width:90px"><label>Défi %</label><input id="od_' + esc(s.code) + '" inputmode="numeric" value="' + (r ? r.defi : d.defi_defaut) + '"></div>' +
      '<div style="flex:none"><button class="sec" id="ob_' + esc(s.code) + '" onclick="objRegler(\'' + esc(s.code) + '\')">Enregistrer</button></div></div>';
    h += '</div>';
  });
  if (totO) h += '<div class="card"><b>Toutes les stations</b><div>' + fmt(Math.round(totV)) + ' / ' + fmt(totO) + ' gal' + (courant ? ' · attendu à ce jour ' + fmt(Math.round(totA)) : '') + '</div></div>';
  view(h);
}
function objRegler(code) {
  var o = $('oo_' + code).value, df = $('od_' + code).value, b = $('ob_' + code);
  b.disabled = true; b.textContent = 'Envoi…';
  call('objectifRegler', { station: code, mois: OBJ.d.mois, objectif_gal: o, defi_pct: df }).then(function (d) { OBJ.d = d; rendreObjectifs(d.msg); })
    .catch(function (e) { b.disabled = false; b.textContent = 'Enregistrer'; alerte(e.erreur || 'Pas de connexion.'); });
}
