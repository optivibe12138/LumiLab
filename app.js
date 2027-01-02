/* ==========================================================
   LumiLab · 主控制器
   - 实时 WebGL 胶片滤镜取景（Android 自动尝试 ImageCapture.takePhoto() 拿高像素静帧）
   - 原画拍照 / 相册导入 / 桌面拖拽
   - IndexedDB 非破坏性底片库（originalBlob + recipe JSON 分离存储）
   - 直拍模式 & 胶卷暗房模式（12 / 24 / 27 张 → 送去冲洗 → 灯箱联系表导出）
   ========================================================== */
(function () {
  "use strict";

  const E = window.LumiFilmEngine;
  const RATIOS = ["auto", "3:4", "4:3", "1:1", "2:3", "16:9"];
  const RATIO_LABEL = { auto: "原画幅", "3:4": "3:4", "4:3": "4:3", "1:1": "1:1", "2:3": "2:3", "16:9": "16:9" };
  const ROLL_SIZES = [12, 24, 27];
  const FRAME_MODES = [
    { id: "none", label: "无" },
    { id: "thin", label: "细白边" },
    { id: "polaroid", label: "拍立得" },
  ];
  const PARAMS = [
    { key: "exposure", label: "曝光 EV", min: -1.5, max: 1.5, step: 0.05, def: 0 },
    { key: "temp", label: "色温", min: -0.6, max: 0.6, step: 0.02, def: 0 },
    { key: "tint", label: "色调", min: -0.5, max: 0.5, step: 0.02, def: 0 },
    { key: "highlights", label: "高光", min: -1, max: 1, step: 0.05, def: 0 },
    { key: "shadows", label: "暗部", min: -1, max: 1, step: 0.05, def: 0 },
    { key: "intensity", label: "浓淡", min: 0, max: 1, step: 0.02, def: 1 },
    { key: "grain", label: "颗粒", min: 0, max: 1.2, step: 0.03, def: 0.2 },
    { key: "halation", label: "辉光", min: 0, max: 1.4, step: 0.04, def: 0.18 },
    { key: "vignette", label: "暗角", min: 0, max: 1, step: 0.03, def: 0.12 },
    { key: "fade", label: "褪黑", min: 0, max: 1, step: 0.03, def: 0 },
  ];

  /* IndexedDB 非破坏性底片库 */
  const DB_NAME = "lumilab_db_v1";
  const STORE_NAME = "frames";
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function dbPut(item) {
    const db = await openDb();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => res(item);
      tx.onerror = () => rej(tx.error);
    });
  }

  async function dbGetAll() {
    const db = await openDb();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => res((req.result || []).sort((a, b) => b.createdAt - a.createdAt));
      req.onerror = () => rej(req.error);
    });
  }

  async function dbDelete(id) {
    const db = await openDb();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }

  async function dbClear() {
    const db = await openDb();
    return new Promise((res, rej) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }

  /* 状态 */
  let recipe = { ...E.DEFAULT_RECIPE };
  let activeParam = "exposure";
  let mode = "instant"; // "instant" | "roll"
  let rollSize = 27;
  let rollFrames = []; // 未冲洗胶卷帧
  let gridOn = false;
  let sourceKind = "demo"; // "demo" | "camera" | "image"
  let demoIdx = 0;
  let demoCanvas = null;
  let editImg = null;
  let editBlob = null;
  let editFrameId = null;
  let editCreatedAt = Date.now();
  let compareOrig = false;
  let stream = null;
  let facing = "environment";
  let imageCapture = null;
  let rafId = null;
  let glRenderer = null;
  let audioCtx = null;
  let exportFmt = "jpeg";
  let exportBlob = null;
  let exportFilename = "lumilab.jpg";
  let toastTimer = null;

  /* 元素引用 */
  const canvas = document.getElementById("gl-canvas");
  const video = document.getElementById("cam-video");
  const frameShell = document.getElementById("frame-shell");

  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  function showStockBadge(name) {
    const el = document.getElementById("stock-toast");
    if (!el) return;
    el.textContent = name;
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, 950);
  }

  function playShutterSound() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const t = audioCtx.currentTime;
      const buf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * 0.08), audioCtx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (d.length * 0.2));
      const s = audioCtx.createBufferSource();
      s.buffer = buf;
      const f = audioCtx.createBiquadFilter();
      f.type = "bandpass";
      f.frequency.value = 1800;
      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.24, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      s.connect(f);
      f.connect(g);
      g.connect(audioCtx.destination);
      s.start(t);
    } catch {}
    if (navigator.vibrate) try { navigator.vibrate(14); } catch {}
  }

  function flashShutter() {
    const fl = document.getElementById("shutter-flash");
    if (!fl) return;
    fl.classList.add("is-on");
    setTimeout(() => fl.classList.remove("is-on"), 90);
  }

  /* 内置 3 张高质量测试样片（无外网依赖，方便立刻对比 12 卷滤镜！） */
  function buildDemoCanvas(idx = 0) {
    const c = document.createElement("canvas");
    c.width = 960;
    c.height = 1280;
    const ctx = c.getContext("2d");

    if (idx % 3 === 0) {
      // 场景 1：日落海岸 + 金色太阳高光（测暖金 / Halation / 肤色过渡）
      const sky = ctx.createLinearGradient(0, 0, 0, 760);
      sky.addColorStop(0, "#2b426b");
      sky.addColorStop(0.45, "#a6645a");
      sky.addColorStop(0.82, "#f0a56b");
      sky.addColorStop(1, "#ffe4ad");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 960, 760);

      // 太阳高光
      const sun = ctx.createRadialGradient(540, 560, 12, 540, 560, 190);
      sun.addColorStop(0, "#fffdf5");
      sun.addColorStop(0.32, "rgba(255,226,162,0.9)");
      sun.addColorStop(1, "rgba(255,160,92,0)");
      ctx.fillStyle = sun;
      ctx.beginPath();
      ctx.arc(540, 560, 190, 0, Math.PI * 2);
      ctx.fill();

      // 远山
      ctx.fillStyle = "#4b4354";
      ctx.beginPath();
      ctx.moveTo(0, 740);
      ctx.quadraticCurveTo(180, 620, 380, 710);
      ctx.quadraticCurveTo(640, 590, 960, 700);
      ctx.lineTo(960, 780);
      ctx.lineTo(0, 780);
      ctx.closePath();
      ctx.fill();

      // 海面反光
      const sea = ctx.createLinearGradient(0, 740, 0, 1280);
      sea.addColorStop(0, "#3b4e69");
      sea.addColorStop(0.4, "#243347");
      sea.addColorStop(1, "#121822");
      ctx.fillStyle = sea;
      ctx.fillRect(0, 740, 960, 540);
      for (let i = 0; i < 42; i++) {
        const y = 758 + i * 11;
        const w = 220 - i * 3 + Math.sin(i * 1.9) * 38;
        ctx.fillStyle = `rgba(255, 224, 162, ${(0.55 - i * 0.011).toFixed(2)})`;
        ctx.fillRect(540 - w / 2 + Math.sin(i) * 18, y, Math.max(20, w), 4);
      }
      // 人物剪影与绿植色块
      ctx.fillStyle = "#3f6a52";
      ctx.beginPath();
      ctx.arc(130, 960, 150, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e6b89c";
      ctx.beginPath();
      ctx.arc(360, 690, 36, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#2b2429";
      ctx.fillRect(322, 728, 76, 175);
    } else if (idx % 3 === 1) {
      // 场景 2：深夜霓虹街道（测 Cine 800T 强红边辉光与冷暖对撞）
      const bg = ctx.createLinearGradient(0, 0, 0, 1280);
      bg.addColorStop(0, "#0b1424");
      bg.addColorStop(0.55, "#152136");
      bg.addColorStop(1, "#0d0f14");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 960, 1280);

      // 建筑剪影
      ctx.fillStyle = "#0e131d";
      ctx.fillRect(0, 180, 290, 820);
      ctx.fillRect(670, 120, 290, 880);

      // 霓虹灯牌
      const drawLamp = (x, y, r, core, halo) => {
        const g = ctx.createRadialGradient(x, y, 4, x, y, r);
        g.addColorStop(0, core);
        g.addColorStop(0.35, halo);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      };
      drawLamp(250, 410, 150, "#fff8f2", "rgba(255,70,50,0.85)");
      drawLamp(710, 340, 160, "#fffef5", "rgba(255,190,82,0.85)");
      drawLamp(480, 560, 140, "#f0ffff", "rgba(70,195,220,0.65)");
      ctx.fillStyle = "#fff5eb";
      ctx.fillRect(210, 370, 82, 82);
      ctx.fillStyle = "#ffd68a";
      ctx.fillRect(682, 295, 58, 92);

      // 雨夜地面倒影
      const rd = ctx.createLinearGradient(0, 860, 0, 1280);
      rd.addColorStop(0, "#1c2636");
      rd.addColorStop(1, "#090c12");
      ctx.fillStyle = rd;
      ctx.fillRect(0, 860, 960, 420);
      drawLamp(260, 1020, 180, "rgba(255,110,80,0.5)", "rgba(255,60,40,0)");
      drawLamp(690, 1040, 190, "rgba(255,205,110,0.5)", "rgba(255,170,70,0)");
      drawLamp(480, 980, 140, "rgba(80,205,230,0.35)", "rgba(60,180,210,0)");
    } else {
      // 场景 3：日系晴空森林与白墙咖啡馆（测 Verdant 400 / Airy 200 / Mono 400）
      const sky = ctx.createLinearGradient(0, 0, 0, 620);
      sky.addColorStop(0, "#4e8bc2");
      sky.addColorStop(1, "#cce5f4");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 960, 620);
      // 白云
      ctx.fillStyle = "#fffef9";
      ctx.beginPath();
      ctx.arc(280, 240, 74, 0, Math.PI * 2);
      ctx.arc(360, 220, 90, 0, Math.PI * 2);
      ctx.arc(445, 245, 68, 0, Math.PI * 2);
      ctx.fill();
      // 白墙
      ctx.fillStyle = "#f2ece2";
      ctx.fillRect(0, 600, 960, 680);
      // 木窗与阴影
      ctx.fillStyle = "#8a5a3a";
      ctx.fillRect(190, 680, 280, 320);
      ctx.fillStyle = "#2b3842";
      ctx.fillRect(212, 702, 236, 276);
      // 翠绿枝叶
      ctx.fillStyle = "#3f7d4e";
      ctx.beginPath(); ctx.arc(770, 560, 190, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#6aa86a";
      ctx.beginPath(); ctx.arc(690, 460, 130, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#c94f3d";
      ctx.fillRect(580, 940, 140, 180);
    }

    return c;
  }

  function getCurrentSourceSize() {
    if (sourceKind === "camera" && stream && video.readyState >= 2) {
      return { w: video.videoWidth || 1280, h: video.videoHeight || 960 };
    }
    if (sourceKind === "image" && editImg) {
      return { w: editImg.width || editImg.naturalWidth || 960, h: editImg.height || editImg.naturalHeight || 1280 };
    }
    if (demoCanvas) return { w: demoCanvas.width, h: demoCanvas.height };
    return { w: 3, h: 4 };
  }

  function resizeViewportCanvas() {
    const src = getCurrentSourceSize();
    const ratio = E.ratioValue(recipe.ratio, src.w, src.h);
    const rect = frameShell.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    let drawW = rect.width;
    let drawH = drawW / ratio;
    if (drawH > rect.height) {
      drawH = rect.height;
      drawW = drawH * ratio;
    }
    canvas.style.width = `${Math.round(drawW)}px`;
    canvas.style.height = `${Math.round(drawH)}px`;
    const targetW = Math.max(240, Math.round(drawW * dpr));
    const targetH = Math.max(240, Math.round(drawH * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const dp = document.getElementById("date-preview");
    if (dp) {
      dp.hidden = !recipe.dateStamp;
      dp.textContent = E.formatQuartzDate(sourceKind === "image" ? editCreatedAt : Date.now());
      const offX = Math.max(0, (rect.width - drawW) * 0.5);
      const offY = Math.max(0, (rect.height - drawH) * 0.5);
      dp.style.right = `${Math.round(offX + drawW * 0.065)}px`;
      dp.style.bottom = `${Math.round(offY + Math.max(drawH * 0.055, 48))}px`;
    }
  }

  function renderFrame() {
    if (!glRenderer) return;
    const activeRecipe = compareOrig ? { ...recipe, intensity: 0, vignette: 0, grain: 0, halation: 0 } : recipe;
    if (sourceKind === "camera" && stream && video.readyState >= 2) {
      glRenderer.render(video, video.videoWidth || 1280, video.videoHeight || 720, activeRecipe, {
        flipX: facing === "user",
        seed: (Date.now() % 10000) / 100,
      });
    } else if (sourceKind === "image" && editImg) {
      glRenderer.render(editImg, editImg.width || editImg.naturalWidth, editImg.height || editImg.naturalHeight, activeRecipe, {
        flipX: false,
        seed: 2.3,
      });
    } else if (demoCanvas) {
      glRenderer.render(demoCanvas, demoCanvas.width, demoCanvas.height, activeRecipe, {
        flipX: false,
        seed: 1.7,
      });
    }
  }

  function startLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    const loop = () => {
      if (sourceKind === "camera") renderFrame();
      rafId = requestAnimationFrame(loop);
    };
    loop();
  }

  /* 摄像头控制（优先最高清晰度 + Android ImageCapture.takePhoto() 双轨出片） */
  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    imageCapture = null;
  }

  async function startCamera(nextFacing = facing) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast("当前环境不支持实时相机（请用 HTTPS 或点「原画拍照」）");
      return;
    }
    const prevFacing = facing;
    facing = nextFacing;
    // 在用户点击手势内立刻发起 getUserMedia，并做三级参数降级兼容 iOS 主屏幕 PWA
    const attempts = [
      { video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false },
      { video: { facingMode: facing }, audio: false },
      { video: true, audio: false },
    ];
    let gotStream = null;
    let lastErr = null;
    for (let i = 0; i < attempts.length; i++) {
      try {
        gotStream = await navigator.mediaDevices.getUserMedia(attempts[i]);
        break;
      } catch (err) {
        lastErr = err;
        const name = (err && err.name) || "";
        // 权限明确被拒绝时不再无谓重试，直接提示用户
        if (name === "NotAllowedError" || name === "PermissionDeniedError") break;
      }
    }

    if (!gotStream) {
      facing = prevFacing;
      const name = (lastErr && lastErr.name) || "UnknownError";
      const detail = (lastErr && lastErr.message) ? ` (${lastErr.message})` : "";
      let permState = "unknown";
      try {
        if (navigator.permissions && navigator.permissions.query) {
          const ps = await navigator.permissions.query({ name: "camera" });
          permState = ps.state;
        }
      } catch {}
      const isWebView = /; wv\)|Version\/\d+\.\d+/i.test(navigator.userAgent);
      const hint = document.getElementById("hint-line");
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
        const msg = isStandalone
          ? `拒绝详情：[${name}${detail}] 权限=${permState} ${isWebView ? "WebView容器" : "独立模式"} · 可用「原画拍照」或改用 Chrome 打开重装桌面图标`
          : `未获取相机权限：[${name}${detail}] 权限=${permState} · 请在地址栏允许相机`;
        showToast(`相机被拒绝：${permState}（点底部看详情）`);
        if (hint) hint.textContent = msg;
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        showToast("相机正被其他应用占用，请关闭后台相机后重试");
        if (hint) hint.textContent = `相机正被占用：[${name}${detail}]`;
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        showToast("未检测到可用摄像头，请用「原画拍照」或「选相册」");
      } else {
        showToast(`相机启动失败（${name}）`);
        if (hint) hint.textContent = `相机错误：[${name}${detail}] 权限=${permState}`;
      }
      return;
    }

    stopCamera();
    stream = gotStream;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.muted = true;
    video.srcObject = stream;
    try {
      await video.play();
    } catch {
      await new Promise((res) => {
        const done = () => res();
        video.addEventListener("loadedmetadata", done, { once: true });
        setTimeout(done, 800);
      });
      video.play().catch(() => {});
    }

    // Android Chrome 支持 ImageCapture.takePhoto() 拉取传感器更高静态分辨率
    const track = stream.getVideoTracks()[0];
    if (track && "ImageCapture" in window) {
      try { imageCapture = new window.ImageCapture(track); } catch { imageCapture = null; }
    }

    sourceKind = "camera";
    document.getElementById("source-pill-bar").hidden = true;
    document.getElementById("edit-floating-bar").hidden = true;
    const settings = track && track.getSettings ? track.getSettings() : {};
    const resTxt = settings.width && settings.height ? ` (${settings.width}×${settings.height})` : "";
    document.getElementById("hint-line").textContent = imageCapture
      ? `双轨高清直拍已开启${resTxt} · 快门抓取高像素静帧`
      : `实时滤镜取景已开启${resTxt} · 夜景/逆光推荐「原画拍照」`;
    resizeViewportCanvas();
    renderFrame();
    showToast(facing === "user" ? "已切前置镜头" : "已开启后置主摄");
  }

  /* 彻底解决安卓/iPhone 手机拍照 EXIF 旋转导致 WebGL 横竖颠倒（90° 侧躺）的 Bug */
  async function decodeUprightCanvas(blob, maxEdge = 4096) {
    let source = null;
    let sw = 0;
    let sh = 0;
    try {
      if ("createImageBitmap" in window) {
        source = await createImageBitmap(blob, { imageOrientation: "from-image" });
        sw = source.width;
        sh = source.height;
      }
    } catch {
      source = null;
    }
    if (!source) {
      const url = URL.createObjectURL(blob);
      try {
        source = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = url;
        });
        sw = source.naturalWidth || source.width;
        sh = source.naturalHeight || source.height;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    // 烘焙成正向像素画布，确保 WebGL texImage2D 永远读取正确方向（零侧躺！）
    const scale = Math.max(sw, sh) > maxEdge ? maxEdge / Math.max(sw, sh) : 1;
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(sw * scale));
    out.height = Math.max(1, Math.round(sh * scale));
    const ctx = out.getContext("2d");
    ctx.drawImage(source, 0, 0, out.width, out.height);
    if (source && typeof source.close === "function") try { source.close(); } catch {}
    return out;
  }

  async function loadImageFromBlob(blob, createdAt = Date.now(), existingId = null) {
    const upright = await decodeUprightCanvas(blob, 4096);
    stopCamera();
    editImg = upright;
    editBlob = blob;
    editFrameId = existingId;
    editCreatedAt = createdAt;
    sourceKind = "image";
    document.getElementById("source-pill-bar").hidden = true;
    document.getElementById("edit-floating-bar").hidden = false;
    document.getElementById("btn-ratio").textContent = RATIO_LABEL[recipe.ratio] || recipe.ratio;
    document.getElementById("hint-line").textContent = `原图 ${upright.width}×${upright.height} · 已自动校正方向 · 非破坏性编辑`;
    resizeViewportCanvas();
    renderFrame();
    return upright;
  }

  async function canvasToBlob(c, fmt = "jpeg") {
    return new Promise((res) => {
      c.toBlob((b) => res(b), fmt === "png" ? "image/png" : "image/jpeg", fmt === "png" ? undefined : 0.95);
    });
  }

  async function makeThumbDataUrl(source, w, h, r) {
    const tc = E.renderToCanvas(source, w, h, { ...r, frame: "none", dateStamp: false }, { maxEdge: 360 });
    return tc.toDataURL("image/jpeg", 0.72);
  }

  /* 按快门：支持双轨 capture + 直拍 / 胶卷暗房两种模式 */
  async function handleShutter() {
    playShutterSound();
    flashShutter();

    let origBlob = null;
    let srcEl = null;
    let sw = 0;
    let sh = 0;
    let flipX = false;

    if (sourceKind === "camera" && stream) {
      // Android 优先 takePhoto() 拿满血高像素底片（并经 decodeUprightCanvas 自动校正 EXIF 方向！）
      if (imageCapture && typeof imageCapture.takePhoto === "function") {
        try {
          origBlob = await imageCapture.takePhoto();
          srcEl = await decodeUprightCanvas(origBlob, 4096);
          sw = srcEl.width;
          sh = srcEl.height;
        } catch {}
      }
      if (!srcEl) {
        const cap = document.createElement("canvas");
        sw = video.videoWidth || 1280;
        sh = video.videoHeight || 720;
        cap.width = sw;
        cap.height = sh;
        const cctx = cap.getContext("2d");
        if (facing === "user") {
          cctx.translate(sw, 0);
          cctx.scale(-1, 1);
        }
        cctx.drawImage(video, 0, 0, sw, sh);
        origBlob = await canvasToBlob(cap, "jpeg");
        srcEl = cap;
      }
      flipX = false;
    } else if (sourceKind === "image" && editImg) {
      srcEl = editImg;
      sw = editImg.width || editImg.naturalWidth;
      sh = editImg.height || editImg.naturalHeight;
      origBlob = editBlob;
    } else {
      srcEl = demoCanvas;
      sw = demoCanvas.width;
      sh = demoCanvas.height;
      origBlob = await canvasToBlob(demoCanvas, "jpeg");
    }

    const nowTs = Date.now();
    const frameRecipe = { ...recipe };
    const id = "f_" + nowTs + "_" + Math.random().toString(36).slice(2, 6);

    if (mode === "roll") {
      // 胶卷模式：盲拍不弹预览，压入未冲洗胶卷
      rollFrames.push({ id, createdAt: nowTs, originalBlob: origBlob, recipe: frameRecipe, sw, sh });
      updateRollBar();
      if (rollFrames.length >= rollSize) {
        showToast(`本卷 ${rollSize} 张已拍满，正在送去冲洗！`);
        await developCurrentRoll();
      } else {
        showToast(`已摄入第 ${rollFrames.length} 张 · 剩 ${rollSize - rollFrames.length} 张`);
      }
      return;
    }

    // 直拍模式：非破坏性存入 IndexedDB + 立即打开冲印导出弹层
    const thumb = await makeThumbDataUrl(srcEl, sw, sh, frameRecipe);
    await dbPut({ id, createdAt: nowTs, originalBlob: origBlob, recipe: frameRecipe, thumb, sw, sh });
    await refreshLightboxCount();
    openExportModal(srcEl, sw, sh, frameRecipe, nowTs, flipX);
  }

  async function developCurrentRoll() {
    if (!rollFrames.length) {
      showToast("胶卷还是空的，先拍几张再冲洗吧");
      return;
    }
    const ov = document.getElementById("develop-overlay");
    document.getElementById("dev-title").textContent = `暗房显影中（${rollFrames.length} 张）`;
    ov.hidden = false;

    const batch = rollFrames.slice();
    rollFrames = [];
    updateRollBar();

    for (const f of batch) {
      try {
        const upright = await decodeUprightCanvas(f.originalBlob, 4096);
        const thumb = await makeThumbDataUrl(upright, upright.width, upright.height, f.recipe);
        await dbPut({
          id: f.id,
          createdAt: f.createdAt,
          originalBlob: f.originalBlob,
          recipe: f.recipe,
          thumb,
          sw: upright.width,
          sh: upright.height,
        });
      } catch {}
    }

    await new Promise((r) => setTimeout(r, 900));
    ov.hidden = true;
    await refreshLightboxCount();
    openLightbox();
    showToast(`冲印完成，共 ${batch.length} 张已铺入灯箱`);
  }

  async function openExportModal(srcEl, sw, sh, r, createdAt, flipX = false) {
    const outCanvas = E.renderToCanvas(srcEl, sw, sh, r, { maxEdge: 3600, createdAt, flipX });
    exportFilename = `lumilab_${r.stock}_${new Date(createdAt).toISOString().slice(0, 10)}.${exportFmt === "png" ? "png" : "jpg"}`;
    exportBlob = await canvasToBlob(outCanvas, exportFmt);
    const imgEl = document.getElementById("exp-img");
    if (imgEl.dataset.url) URL.revokeObjectURL(imgEl.dataset.url);
    const url = URL.createObjectURL(exportBlob);
    imgEl.dataset.url = url;
    imgEl.src = url;
    document.getElementById("exp-meta").textContent = `${E.getStock(r.stock).name} · ${outCanvas.width}×${outCanvas.height} · ${(exportBlob.size / 1024 / 1024).toFixed(2)} MB`;
    document.getElementById("modal-export").hidden = false;
  }

  async function reExportFromModal() {
    let srcEl = demoCanvas;
    let sw = demoCanvas.width;
    let sh = demoCanvas.height;
    let ts = Date.now();
    if (sourceKind === "image" && editImg) {
      srcEl = editImg; sw = editImg.width || editImg.naturalWidth; sh = editImg.height || editImg.naturalHeight; ts = editCreatedAt;
    } else if (sourceKind === "camera" && stream && video.readyState >= 2) {
      srcEl = video; sw = video.videoWidth; sh = video.videoHeight;
    }
    await openExportModal(srcEl, sw, sh, recipe, ts, false);
  }

  async function exportContactSheet() {
    const items = await dbGetAll();
    if (!items.length) { showToast("灯箱里还没有照片"); return; }
    const pick = items.slice(0, 12);
    const cols = 3;
    const rows = Math.ceil(pick.length / cols);
    const cellW = 420;
    const cellH = 540;
    const pad = 28;
    const header = 100;
    const cs = document.createElement("canvas");
    cs.width = cols * cellW + (cols + 1) * pad;
    cs.height = header + rows * cellH + (rows + 1) * pad + 40;
    const ctx = cs.getContext("2d");
    ctx.fillStyle = "#110e0c";
    ctx.fillRect(0, 0, cs.width, cs.height);
    ctx.fillStyle = "#f4ece2";
    ctx.font = `700 34px "STZhongsong", Georgia, serif`;
    ctx.fillText("LumiLab Contact Sheet", pad, 62);
    ctx.fillStyle = "#e8a849";
    ctx.font = `700 20px ui-monospace, monospace`;
    ctx.textAlign = "right";
    ctx.fillText(`${pick.length} FRAMES · ${E.formatQuartzDate(Date.now())}`, cs.width - pad, 60);
    ctx.textAlign = "left";

    for (let i = 0; i < pick.length; i++) {
      const it = pick[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (cellW + pad);
      const y = header + pad + row * (cellH + pad);
      const im = await new Promise((res) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = () => res(null);
        el.src = it.thumb;
      });
      if (im) ctx.drawImage(im, x, y, cellW, cellH - 42);
      ctx.fillStyle = "#d99f4c";
      ctx.font = `700 16px ui-monospace, monospace`;
      ctx.fillText(`${String(i + 1).padStart(2, "0")}  ${E.getStock(it.recipe.stock).name}`, x, y + cellH - 12);
    }

    const blob = await canvasToBlob(cs, "jpeg");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lumilab_contact_sheet_${new Date().toISOString().slice(0, 10)}.jpg`;
    a.click();
    showToast("已导出联系表图片");
  }

  /* UI 渲染 */
  function renderStocks() {
    const strip = document.getElementById("stock-strip");
    strip.innerHTML = E.STOCKS.map((st) => `
      <button type="button" class="stock-card ${st.id === recipe.stock ? "active" : ""}" data-stock="${st.id}">
        <span class="stock-swatch" style="background:${st.accent}"></span>
        <strong>${st.name}</strong>
        <span>${st.cn}</span>
      </button>
    `).join("");
  }

  function renderScanners() {
    const el = document.getElementById("scanner-seg");
    el.innerHTML = E.SCANNERS.map((sc) => `
      <button type="button" class="${sc.id === recipe.scanner ? "active" : ""}" data-scanner="${sc.id}">${sc.name.split(" ")[0]}</button>
    `).join("");
  }

  function renderParamChips() {
    const el = document.getElementById("param-chips");
    el.innerHTML = PARAMS.map((p) => `
      <button type="button" class="${p.key === activeParam ? "active" : ""}" data-param="${p.key}">${p.label.split(" ")[0]}</button>
    `).join("");
    syncDial();
  }

  function syncDial() {
    const p = PARAMS.find((x) => x.key === activeParam) || PARAMS[0];
    const range = document.getElementById("dial-range");
    const v = Number(recipe[p.key] ?? p.def);
    document.getElementById("dial-label").textContent = p.label;
    document.getElementById("dial-val").textContent = (v > 0 && p.min < 0 ? "+" : "") + v.toFixed(2);
    range.min = String(p.min);
    range.max = String(p.max);
    range.step = String(p.step);
    range.value = String(v);
    document.getElementById("btn-toggle-date").textContent = `日期戳：${recipe.dateStamp ? "开" : "关"}`;
    document.getElementById("btn-toggle-date").classList.toggle("active", Boolean(recipe.dateStamp));
    const fm = FRAME_MODES.find((f) => f.id === recipe.frame) || FRAME_MODES[0];
    document.getElementById("btn-cycle-frame").textContent = `相框：${fm.label}`;
    document.getElementById("btn-cycle-frame").classList.toggle("active", recipe.frame !== "none");
  }

  function updateRollBar() {
    document.getElementById("roll-bar").hidden = mode !== "roll";
    document.getElementById("roll-stock-name").textContent = E.getStock(recipe.stock).name;
    document.getElementById("roll-remaining").textContent = String(Math.max(0, rollSize - rollFrames.length));
    document.getElementById("roll-size").textContent = String(rollSize);
    document.getElementById("btn-roll-size").textContent = `${rollSize}张`;
  }

  async function refreshLightboxCount() {
    try {
      const items = await dbGetAll();
      document.getElementById("lightbox-count").textContent = String(items.length);
    } catch {}
  }

  async function openLightbox() {
    const items = await dbGetAll();
    const grid = document.getElementById("lb-grid");
    const empty = document.getElementById("lb-empty");
    empty.hidden = items.length > 0;
    grid.innerHTML = items.map((it) => `
      <div class="lb-item" data-open-id="${it.id}">
        <img src="${it.thumb}" alt="" />
        <span class="lb-tag">${E.getStock(it.recipe?.stock).name}</span>
        <button type="button" class="lb-del" data-del-id="${it.id}" aria-label="删除">×</button>
      </div>
    `).join("");
    document.getElementById("modal-lightbox").hidden = false;
  }

  /* 事件绑定 */
  function bindEvents() {
    document.getElementById("stock-strip").addEventListener("click", (e) => {
      const b = e.target.closest("[data-stock]");
      if (!b) return;
      recipe.stock = b.dataset.stock;
      const st = E.getStock(recipe.stock);
      renderStocks();
      updateRollBar();
      showStockBadge(`${st.name} · ${st.cn}`);
      renderFrame();
    });

    document.getElementById("scanner-seg").addEventListener("click", (e) => {
      const b = e.target.closest("[data-scanner]");
      if (!b) return;
      recipe.scanner = b.dataset.scanner;
      renderScanners();
      showToast(E.getScanner(recipe.scanner).cn);
      renderFrame();
    });

    document.getElementById("param-chips").addEventListener("click", (e) => {
      const b = e.target.closest("[data-param]");
      if (!b) return;
      activeParam = b.dataset.param;
      renderParamChips();
    });

    document.getElementById("dial-range").addEventListener("input", (e) => {
      recipe[activeParam] = Number(e.target.value);
      syncDial();
      renderFrame();
    });

    document.getElementById("btn-dial-reset").addEventListener("click", () => {
      const p = PARAMS.find((x) => x.key === activeParam);
      if (p) { recipe[p.key] = p.def; syncDial(); renderFrame(); }
    });

    document.getElementById("btn-toggle-dial").addEventListener("click", (e) => {
      const panel = document.getElementById("dial-panel");
      panel.hidden = !panel.hidden;
      e.currentTarget.textContent = panel.hidden ? "暗房精修 ▾" : "收起精修 ▴";
      resizeViewportCanvas();
      renderFrame();
    });

    document.getElementById("btn-toggle-date").addEventListener("click", () => {
      recipe.dateStamp = !recipe.dateStamp;
      syncDial();
      resizeViewportCanvas();
    });

    document.getElementById("btn-cycle-frame").addEventListener("click", () => {
      const i = FRAME_MODES.findIndex((f) => f.id === recipe.frame);
      recipe.frame = FRAME_MODES[(i + 1) % FRAME_MODES.length].id;
      syncDial();
      showToast(`导出相框：${FRAME_MODES[(i + 1) % FRAME_MODES.length].label}`);
    });

    document.getElementById("btn-reset-all").addEventListener("click", () => {
      const st = recipe.stock;
      recipe = { ...E.DEFAULT_RECIPE, stock: st };
      syncDial();
      renderScanners();
      resizeViewportCanvas();
      renderFrame();
      showToast("已重置当前配方");
    });

    document.getElementById("btn-ratio").addEventListener("click", (e) => {
      const i = RATIOS.indexOf(recipe.ratio);
      recipe.ratio = RATIOS[(i + 1) % RATIOS.length];
      e.currentTarget.textContent = RATIO_LABEL[recipe.ratio] || recipe.ratio;
      resizeViewportCanvas();
      renderFrame();
    });

    document.getElementById("btn-grid").addEventListener("click", (e) => {
      gridOn = !gridOn;
      e.currentTarget.classList.toggle("active", gridOn);
      document.getElementById("grid-overlay").hidden = !gridOn;
    });

    document.getElementById("mode-seg").addEventListener("click", (e) => {
      const b = e.target.closest("[data-mode]");
      if (!b) return;
      mode = b.dataset.mode;
      document.querySelectorAll("#mode-seg button").forEach((x) => x.classList.toggle("active", x.dataset.mode === mode));
      updateRollBar();
      showToast(mode === "roll" ? "胶卷模式：盲拍不回看，拍完送去冲洗" : "直拍模式：按下快门立即预览导出");
    });

    document.getElementById("btn-roll-size").addEventListener("click", () => {
      const i = ROLL_SIZES.indexOf(rollSize);
      rollSize = ROLL_SIZES[(i + 1) % ROLL_SIZES.length];
      updateRollBar();
    });

    document.getElementById("btn-develop-roll").addEventListener("click", developCurrentRoll);
    document.getElementById("btn-shutter").addEventListener("click", handleShutter);
    document.getElementById("btn-start-cam").addEventListener("click", () => startCamera("environment"));
    document.getElementById("btn-native-cam").addEventListener("click", () => document.getElementById("input-native-cam").click());
    document.getElementById("btn-pick-file").addEventListener("click", () => document.getElementById("input-album").click());
    document.getElementById("btn-album-dock").addEventListener("click", () => document.getElementById("input-album").click());

    document.getElementById("btn-demo-scene").addEventListener("click", () => {
      demoIdx = (demoIdx + 1) % 3;
      demoCanvas = buildDemoCanvas(demoIdx);
      sourceKind = "demo";
      renderFrame();
      showToast(["日落海岸", "雨夜霓虹", "晴空森系"][demoIdx]);
    });

    document.getElementById("btn-flip-cam").addEventListener("click", () => {
      if (sourceKind === "camera") {
        startCamera(facing === "environment" ? "user" : "environment");
      } else {
        document.getElementById("input-native-cam").click();
      }
    });

    const onFilePicked = async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        await loadImageFromBlob(file, file.lastModified || Date.now());
      } catch {
        showToast("图片读取失败，请换一张试试");
      }
    };
    document.getElementById("input-album").addEventListener("change", onFilePicked);
    document.getElementById("input-native-cam").addEventListener("change", onFilePicked);

    // 桌面拖拽导入原图
    frameShell.addEventListener("dragover", (e) => e.preventDefault());
    frameShell.addEventListener("drop", async (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith("image/")) {
        await loadImageFromBlob(file, file.lastModified || Date.now());
      }
    });

    // 编辑栏操作
    document.getElementById("btn-exit-edit").addEventListener("click", () => {
      sourceKind = "demo";
      editImg = null;
      editBlob = null;
      document.getElementById("edit-floating-bar").hidden = true;
      document.getElementById("source-pill-bar").hidden = false;
      document.getElementById("hint-line").textContent = "内置光影测试片可直接切换 12 卷滤镜 · 手机 HTTPS 可开启实时相机";
      resizeViewportCanvas();
      renderFrame();
    });

    const cmpBtn = document.getElementById("btn-compare-hold");
    const startCmp = () => { compareOrig = true; document.getElementById("compare-badge").hidden = false; renderFrame(); };
    const endCmp = () => { if (!compareOrig) return; compareOrig = false; document.getElementById("compare-badge").hidden = true; renderFrame(); };
    cmpBtn.addEventListener("pointerdown", startCmp);
    window.addEventListener("pointerup", endCmp);
    window.addEventListener("pointercancel", endCmp);

    document.getElementById("btn-export-sheet").addEventListener("click", async () => {
      if (editFrameId) {
        const ew = editImg.width || editImg.naturalWidth;
        const eh = editImg.height || editImg.naturalHeight;
        const thumb = await makeThumbDataUrl(editImg, ew, eh, recipe);
        await dbPut({ id: editFrameId, createdAt: editCreatedAt, originalBlob: editBlob, recipe: { ...recipe }, thumb, sw: ew, sh: eh });
      }
      await reExportFromModal();
    });

    // 灯箱
    document.getElementById("btn-open-lightbox").addEventListener("click", openLightbox);
    document.getElementById("btn-contact-sheet").addEventListener("click", exportContactSheet);
    document.getElementById("btn-clear-lb").addEventListener("click", async () => {
      await dbClear();
      await refreshLightboxCount();
      openLightbox();
      showToast("已清空灯箱");
    });

    document.getElementById("lb-grid").addEventListener("click", async (e) => {
      const del = e.target.closest("[data-del-id]");
      if (del) {
        e.stopPropagation();
        await dbDelete(del.dataset.delId);
        await refreshLightboxCount();
        openLightbox();
        return;
      }
      const card = e.target.closest("[data-open-id]");
      if (!card) return;
      const items = await dbGetAll();
      const hit = items.find((x) => x.id === card.dataset.openId);
      if (!hit) return;
      recipe = { ...E.DEFAULT_RECIPE, ...(hit.recipe || {}) };
      renderStocks();
      renderScanners();
      syncDial();
      document.getElementById("btn-ratio").textContent = RATIO_LABEL[recipe.ratio] || recipe.ratio;
      document.getElementById("modal-lightbox").hidden = true;
      await loadImageFromBlob(hit.originalBlob, hit.createdAt, hit.id);
      showToast("已载入原图底片，可无损重调配方");
    });

    // 导出格式切换与保存
    document.querySelectorAll(".exp-opts [data-fmt]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        exportFmt = btn.dataset.fmt;
        document.querySelectorAll(".exp-opts [data-fmt]").forEach((x) => x.classList.toggle("active", x === btn));
        await reExportFromModal();
      });
    });

    document.getElementById("btn-share-save").addEventListener("click", async () => {
      if (!exportBlob) return;
      const file = new File([exportBlob], exportFilename, { type: exportBlob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: "LumiLab" });
          return;
        } catch {}
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(exportBlob);
      a.download = exportFilename;
      a.click();
      showToast("已触发文件保存");
    });

    document.getElementById("btn-download-file").addEventListener("click", () => {
      if (!exportBlob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(exportBlob);
      a.download = exportFilename;
      a.click();
    });

    // 配方码
    document.getElementById("btn-recipe-code").addEventListener("click", () => {
      document.getElementById("recipe-textarea").value = JSON.stringify(recipe, null, 2);
      document.getElementById("modal-recipe").hidden = false;
    });
    document.getElementById("btn-copy-recipe").addEventListener("click", async () => {
      const txt = document.getElementById("recipe-textarea").value;
      try { await navigator.clipboard.writeText(txt); showToast("已复制配方码"); } catch { showToast("请手动全选复制"); }
    });
    document.getElementById("btn-apply-recipe").addEventListener("click", () => {
      try {
        const parsed = JSON.parse(document.getElementById("recipe-textarea").value);
        recipe = { ...E.DEFAULT_RECIPE, ...parsed };
        renderStocks(); renderScanners(); syncDial();
        document.getElementById("btn-ratio").textContent = RATIO_LABEL[recipe.ratio] || recipe.ratio;
        resizeViewportCanvas();
        renderFrame();
        document.getElementById("modal-recipe").hidden = true;
        showToast("已应用配方");
      } catch {
        showToast("配方 JSON 格式不正确");
      }
    });

    // 关闭弹层
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => { document.getElementById(btn.dataset.close).hidden = true; });
    });
    document.querySelectorAll(".modal").forEach((m) => {
      m.addEventListener("click", (e) => { if (e.target === m) m.hidden = true; });
    });

    // 桌面 Space 键对比原图
    window.addEventListener("keydown", (e) => {
      if (e.code === "Space" && sourceKind === "image" && e.target.tagName !== "TEXTAREA") {
        e.preventDefault();
        startCmp();
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") endCmp();
    });

    window.addEventListener("resize", () => { resizeViewportCanvas(); renderFrame(); });
  }

  function setupInstallBanner() {
    const bar = document.getElementById("install-bar");
    const txt = document.getElementById("install-text");
    const btn = document.getElementById("btn-install-pwa");
    const cls = document.getElementById("btn-dismiss-install");
    if (!bar) return;

    const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
    const dismissed = (() => { try { return localStorage.getItem("lumilab_install_dismissed") === "1"; } catch { return false; } })();
    if (isStandalone || dismissed) return;

    let deferredPrompt = null;
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    if (isIos) {
      txt.textContent = "点底部分享按钮 →「添加到主屏幕」，即可全屏测试";
      bar.hidden = false;
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredPrompt = e;
      txt.textContent = "可安装 LumiLab 到桌面，像原生相机一样打开";
      btn.hidden = false;
      bar.hidden = false;
    });

    btn?.addEventListener("click", async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice.catch(() => {});
      deferredPrompt = null;
      bar.hidden = true;
    });

    cls?.addEventListener("click", () => {
      bar.hidden = true;
      try { localStorage.setItem("lumilab_install_dismissed", "1"); } catch {}
    });

    window.addEventListener("appinstalled", () => {
      bar.hidden = true;
      showToast("已安装到主屏幕");
    });
  }

  function init() {
    demoCanvas = buildDemoCanvas(0);
    glRenderer = E.createRenderer(canvas);
    if (!glRenderer) {
      showToast("当前浏览器未启用 WebGL，建议用 Safari / Chrome 打开");
    }
    renderStocks();
    renderScanners();
    renderParamChips();
    document.getElementById("btn-ratio").textContent = RATIO_LABEL[recipe.ratio] || recipe.ratio;
    updateRollBar();
    refreshLightboxCount();
    bindEvents();
    setupInstallBanner();
    resizeViewportCanvas();
    renderFrame();
    startLoop();
  }

  init();
})();
