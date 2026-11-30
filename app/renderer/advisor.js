'use strict';
// "Best game settings": suggestions for CS2 from this PC's hardware and what the player wants (max FPS,
// visibility, AWP, rifles, aim...). Video settings are shown to set in CS2's menu; console settings (mouse,
// crosshair, viewmodel, radar) can be applied as a small config file. Based on the 2026 consensus: low detail,
// latency reduction on, V-Sync off, boost player contrast on, zoom sensitivity 1.0, pro eDPI around 800–900.
(function (root) {
  const GOALS = {
    balanced: { label: 'Balanced', blurb: 'Smooth FPS and clear enemies — a good default.' },
    fps: { label: 'Max FPS', blurb: 'Every frame you can get, for older or weaker PCs.' },
    visibility: { label: 'See enemies', blurb: 'Clearest player models, shadows and long-range detail.' },
    awp: { label: 'AWPer', blurb: 'Steady scoped aim and a wide, sharp view for long angles.' },
    rifle: { label: 'Rifler', blurb: 'Bigger models, tight crosshair, smooth tracking in sprays.' },
    aim: { label: 'Better aim', blurb: 'Consistent, predictable aim: sensitivity, crosshair and input.' },
  };

  /** 'high' | 'mid' | 'low' from the graphics card, RAM and CPU threads. */
  function tierOf(pc) {
    const g = String(pc.gpu || '');
    let t = pc.integratedOnly ? 'low'
      : /rtx\s?(50\d0|40[6-9]0|30[7-9]0|2080)|4060 ti|rx\s?(9\d{3}|7[7-9]\d0|6[7-9]\d0)|arc b5[78]0/i.test(g) ? 'high'
      : /rtx|gtx\s?16|gtx\s?10[78]0|rx\s?(5[67]00|6[56]\d0|7600|5[89]0)|arc a7/i.test(g) ? 'mid' : 'low';
    const down = { high: 'mid', mid: 'low', low: 'low' };
    if ((pc.ramGB && pc.ramGB < 12) || (pc.threads && pc.threads < 8)) t = down[t];   // CS2 leans on the CPU and memory too
    return t;
  }
  const vendorOf = (gpu) => (/nvidia|geforce|rtx|gtx/i.test(gpu) ? 'nvidia' : /amd|radeon|rx\s?\d/i.test(gpu) ? 'amd' : /intel|arc/i.test(gpu) ? 'intel' : 'other');

  /** Suggestions: { tier, video:[{name,value,why}], cfg:{mouse,crosshair,viewmodel,radar}, tips:[...] }. dpi optional. */
  function advise(pc, goal = 'balanced', dpi = null) {
    const tier = tierOf(pc), v = vendorOf(pc.gpu), hz = pc.refresh || 60;
    const native = pc.width && pc.height ? `${pc.width}×${pc.height}` : 'your monitor\'s native resolution';
    const stretched = goal === 'rifle' || goal === 'aim' || (goal === 'fps' && tier !== 'high') || (goal === 'balanced' && tier === 'low');
    const video = [];
    const add = (name, value, why) => video.push({ name, value, why });
    add('Display mode', 'Fullscreen', 'Lowest input lag (on Windows 10/11 the gap to "Fullscreen Windowed" is tiny). The timeout smoke pop-up may not appear over Fullscreen on every PC — if it doesn\'t on yours, use "Fullscreen Windowed".');
    // named exactly as in CS2's Video menu: pick the aspect ratio first — the resolution list only shows sizes for that ratio
    if (stretched) {
      add('Aspect ratio', 'Normal 4:3', '"4:3 stretched": wider-looking player models and higher FPS — what more than half of pros use. Pick this first; the resolution list then shows 4:3 sizes.');
      add('Resolution', tier === 'low' ? '1024×768' : '1280×960 if listed, otherwise 1440×1080', tier === 'low' ? 'Fewer pixels = more FPS on this PC.' : 'Not every monitor lists 1280×960 — 1440×1080 looks the same, slightly sharper.');
      add('Scaling mode', 'Stretched', 'Fills the screen instead of black bars at the sides. If you still see bars, set scaling to "Full-screen" (NVIDIA Control Panel → Adjust desktop size, "Perform scaling on: GPU") or "Full panel" (AMD Software → Display → GPU Scaling).');
    } else {
      add('Aspect ratio', 'Widescreen 16:9', 'Pick this first — the resolution list only shows widescreen sizes after you do.');
      add('Resolution', native, goal === 'awp' ? 'Full width of view and the sharpest far-away targets for long AWP angles.' : 'Sharpest image and the widest view.');
    }
    add('Refresh rate', `${hz} Hz (the highest your monitor offers)`, 'Make sure CS2 isn\'t stuck at 60 Hz.');
    add('Boost player contrast', 'Enabled', 'Makes players stand out from the background.');
    add('Wait for vertical sync', 'Disabled', 'V-Sync adds input lag.');
    if (v === 'nvidia') add('NVIDIA Reflex low latency', 'Enabled', 'Lower input lag at no FPS cost.');
    else if (v === 'amd') add('AMD Anti-Lag 2', 'Enabled', 'Lower input lag at no FPS cost.');
    const vis = goal !== 'fps';
    add('Multisampling anti-aliasing', goal === 'fps' && tier === 'low' ? 'None' : tier === 'high' ? '4× MSAA' : tier === 'mid' ? '2× MSAA' : 'CMAA2', 'Smooth edges make distant heads easier to see; the cheapest option on weaker PCs.');
    add('Global shadow quality', vis && tier !== 'low' ? 'High' : 'Low', vis && tier !== 'low' ? 'Player shadows show around corners before the player does.' : 'Shadows cost a lot of FPS.');
    add('Dynamic shadows', vis && tier !== 'low' ? 'All' : 'Sun only', 'Shadows from players and lights.');
    add('Model / texture detail', tier === 'high' && goal === 'visibility' ? 'Medium' : 'Low', 'Little visual gain from higher; costs FPS and video memory.');
    add('Texture filtering mode', tier === 'low' ? 'Bilinear' : 'Anisotropic 4×', 'Cheap sharpening of surfaces at angles.');
    add('Shader detail', 'Low', 'Less visual clutter, more FPS.');
    add('Particle detail', 'Low', 'Less smoke/fire clutter on screen, more FPS.');
    add('Ambient occlusion', 'Disabled', 'Darkens corners where enemies hide.');
    add('High dynamic range', 'Performance', 'Faster, and less glare in bright areas.');
    add('FidelityFX Super Resolution', tier === 'low' && goal === 'fps' ? 'Quality' : 'Disabled (highest quality)', tier === 'low' && goal === 'fps' ? 'Renders lower and upscales — a last resort for FPS.' : 'Upscaling blurs small, distant targets.');
    add('Max frames per second', tier === 'low' ? `${Math.max(hz, 120)} (a number you can always hold)` : '0 (no limit)', tier === 'low' ? 'A steady frame rate feels better than one that jumps around.' : 'With latency reduction on, an uncapped frame rate is fine.');

    // ---- console settings (applied as a config file)
    const eDPI = goal === 'awp' || goal === 'aim' ? 800 : 900;
    const mouse = ['zoom_sensitivity_ratio "1"   // scoped aim feels the same as unscoped (79% of pros)'];
    if (dpi && dpi >= 100 && dpi <= 32000) mouse.unshift(`sensitivity "${(eDPI / dpi).toFixed(2)}"   // ${eDPI} eDPI at ${dpi} DPI (pros: ~800–900)`);
    const crosshair = [
      'cl_crosshairstyle "4"   // static: doesn\'t grow when moving or shooting',
      `cl_crosshairsize "${goal === 'awp' ? '1.5' : '2'}"`,
      `cl_crosshairgap "${goal === 'awp' ? '-3' : '-2'}"`,
      `cl_crosshairthickness "${goal === 'visibility' || stretched ? '1' : '0.5'}"`,
      'cl_crosshairdot "0"',
      `cl_crosshair_drawoutline "${goal === 'visibility' ? '1' : '0'}"`,
      'cl_crosshaircolor "1"   // green: stands out on every map',
    ];
    const viewmodel = ['viewmodel_fov "68"   // gun pushed to the side: more of the screen free',
      'viewmodel_offset_x "2.5"', 'viewmodel_offset_y "0"', 'viewmodel_offset_z "-1.5"'];
    const radar = ['cl_radar_always_centered "0"   // see more of the map on the radar', 'cl_radar_scale "0.4"', 'cl_hud_radar_scale "1.15"', 'cl_radar_rotate "1"'];

    const tips = [
      'Windows: Settings → Gaming → Game Mode on.',
      'Windows: Mouse → "Enhance pointer precision" off; pointer speed 6/11.',
      'Mouse: polling rate 1000 Hz or higher in its software.',
    ];
    if (v === 'nvidia') tips.push('NVIDIA Control Panel → CS2: Low Latency Mode On, Power management "Prefer maximum performance"' + (hz > 60 ? ', and G-SYNC on if your monitor has it.' : '.'));
    if (v === 'amd') tips.push('AMD Software → CS2: turn Radeon Chill off; FreeSync on if your monitor has it.');
    if (pc.ramGB && pc.ramGB < 16) tips.push(`Only ${pc.ramGB} GB of memory: close the browser and Discord overlays while playing.`);
    if (hz <= 60) tips.push('Your monitor runs at 60 Hz — a 144 Hz+ monitor is the single biggest upgrade for CS2.');
    if (goal === 'awp') tips.push('AWP: keep zoom sensitivity at 1 and practise quick-scopes on a workshop aim map for 10 minutes before matches.');
    if (goal === 'aim' || goal === 'rifle') tips.push('Aim: warm up 10 minutes on a workshop aim map and in deathmatch before Premier.');
    if (tier === 'low') tips.push('Weak or integrated graphics: plug the laptop in and set Windows power mode to "Best performance".');

    return { tier, vendor: v, goal, stretched, video, cfg: { mouse, crosshair, viewmodel, radar }, tips };
  }

  /** The config file text for the chosen sections. */
  function cfgText(res, parts = ['mouse', 'crosshair', 'viewmodel']) {
    const lines = ['// CheaterFlag — suggested settings (' + (GOALS[res.goal] || GOALS.balanced).label + '). Delete this file or press "Undo" to go back.'];
    for (const p of parts) if (res.cfg[p]) lines.push('', '// ' + p, ...res.cfg[p]);
    return lines.join('\n') + '\n';
  }

  const api = { GOALS, tierOf, vendorOf, advise, cfgText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Advisor = api;
})(typeof window !== 'undefined' ? window : globalThis);
