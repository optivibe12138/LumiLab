/* ==========================================================
   LumiLab · WebGL2 物理灵感胶片模拟引擎 v6
   核心修复：
   1. 修复线性空间抬黑位（toe）与线性叠加 shadowTint 导致的“发灰发黄脏雾”问题
   2. 改为「线性光处理曝光/白平衡/真实高光 Halation → 感知空间胶片 S 曲线与色彩分离」
   3. 12 卷胶片重新精细标定：保住通透黑位、干净高光滚落、柔和肤色与自然颗粒
   4. 新增 ratio: "auto"（原画幅），避免横向照片被裁成竖向
   ========================================================== */

window.LumiFilmEngine = (function () {
  "use strict";

  /* 12 卷重新精细标定的经典胶片特性参数（所有 tint/toe 均为感知空间轻柔量） */
  const STOCKS = [
    {
      id: "golden400",
      name: "Golden 400",
      cn: "暖金日光",
      badge: "400",
      accent: "#e8a849",
      desc: "通透黑位 · 暖金高光 · 柯达日光感",
      isMono: false,
      exposure: 0.04,
      temp: 0.08,
      tint: 0.01,
      contrast: 0.14,
      toe: 0.008,
      shoulder: 0.96,
      sat: 1.07,
      matrix: [
        1.05, -0.03, -0.02,
        0.01,  1.01, -0.02,
       -0.03,  0.01,  0.96,
      ],
      shadowTint: [0.004, 0.004, 0.006],
      highlightTint: [0.032, 0.016, -0.022],
      grainMul: 0.95,
      halationMul: 0.65,
      halationColor: [1.0, 0.34, 0.14],
    },
    {
      id: "portra400",
      name: "Portra 400",
      cn: "奶油人像",
      badge: "400",
      accent: "#e8b498",
      desc: "柔美肤色 · 宽容高光 · 干净微暖",
      isMono: false,
      exposure: 0.08,
      temp: 0.04,
      tint: 0.02,
      contrast: -0.04,
      toe: 0.016,
      shoulder: 0.97,
      sat: 0.96,
      matrix: [
        1.02,  0.01, -0.02,
        0.01,  1.0,  -0.01,
       -0.01,  0.02,  0.99,
      ],
      shadowTint: [-0.006, 0.008, 0.014],
      highlightTint: [0.024, 0.012, -0.008],
      grainMul: 0.65,
      halationMul: 0.45,
      halationColor: [1.0, 0.42, 0.22],
    },
    {
      id: "verdant400",
      name: "Verdant 400",
      cn: "清透森系",
      badge: "400",
      accent: "#6db88b",
      desc: "富士翠绿 · 微青阴影 · 通透草木",
      isMono: false,
      exposure: 0.04,
      temp: -0.04,
      tint: -0.04,
      contrast: 0.1,
      toe: 0.01,
      shoulder: 0.96,
      sat: 1.05,
      matrix: [
        0.97,  0.02,  0.01,
       -0.02,  1.07, -0.02,
       -0.01,  0.02,  1.02,
      ],
      shadowTint: [-0.014, 0.016, 0.016],
      highlightTint: [-0.004, 0.01, 0.004],
      grainMul: 0.85,
      halationMul: 0.45,
      halationColor: [1.0, 0.4, 0.2],
    },
    {
      id: "fuji200",
      name: "Airy 200",
      cn: "日系清风",
      badge: "200",
      accent: "#88c2cf",
      desc: "轻盈低反差 · 淡青天空 · 清亮米白",
      isMono: false,
      exposure: 0.1,
      temp: -0.05,
      tint: -0.03,
      contrast: -0.06,
      toe: 0.022,
      shoulder: 0.97,
      sat: 0.95,
      matrix: [
        0.96,  0.02,  0.02,
       -0.01,  1.04,  0.01,
        0.01,  0.03,  1.03,
      ],
      shadowTint: [-0.012, 0.018, 0.024],
      highlightTint: [0.008, 0.01, 0.0],
      grainMul: 0.62,
      halationMul: 0.4,
      halationColor: [1.0, 0.46, 0.28],
    },
    {
      id: "cine800t",
      name: "Cine 800T",
      cn: "钨丝夜景",
      badge: "800T",
      accent: "#e35a42",
      desc: "冷调青蓝 · 霓虹红边光晕 · 电影夜色",
      isMono: false,
      exposure: -0.02,
      temp: -0.16,
      tint: -0.02,
      contrast: 0.18,
      toe: 0.008,
      shoulder: 0.95,
      sat: 1.06,
      matrix: [
        1.03, -0.03, -0.02,
       -0.03,  1.02,  0.03,
       -0.02,  0.05,  1.09,
      ],
      shadowTint: [-0.028, 0.012, 0.042],
      highlightTint: [0.028, 0.0, -0.016],
      grainMul: 1.15,
      halationMul: 1.9,
      halationColor: [1.0, 0.14, 0.05],
    },
    {
      id: "vision250d",
      name: "Vision 250D",
      cn: "日光电影",
      badge: "250D",
      accent: "#d69258",
      desc: "细腻肩部 · 电影肤色 · 叙事层次",
      isMono: false,
      exposure: 0.02,
      temp: 0.04,
      tint: 0.0,
      contrast: 0.12,
      toe: 0.012,
      shoulder: 0.96,
      sat: 1.0,
      matrix: [
        1.03, -0.01, -0.02,
        0.01,  1.01, -0.01,
       -0.03,  0.01,  0.98,
      ],
      shadowTint: [-0.012, 0.006, 0.014],
      highlightTint: [0.022, 0.012, -0.014],
      grainMul: 0.72,
      halationMul: 0.85,
      halationColor: [1.0, 0.28, 0.1],
    },
    {
      id: "ektar100",
      name: "Vivid 100",
      cn: "浓郁风光",
      badge: "100",
      accent: "#cf684c",
      desc: "深邃晴空 · 浓郁暖红 · 锐利反差",
      isMono: false,
      exposure: -0.02,
      temp: 0.03,
      tint: 0.02,
      contrast: 0.24,
      toe: 0.0,
      shoulder: 0.96,
      sat: 1.24,
      matrix: [
        1.1, -0.06, -0.03,
       -0.02, 1.06, -0.03,
       -0.03, -0.01, 1.08,
      ],
      shadowTint: [-0.006, -0.002, 0.016],
      highlightTint: [0.018, 0.006, -0.012],
      grainMul: 0.42,
      halationMul: 0.45,
      halationColor: [1.0, 0.3, 0.12],
    },
    {
      id: "velvia50",
      name: "Slide 50",
      cn: "戏剧正片",
      badge: "50",
      accent: "#7b63c9",
      desc: "极高反差 · 宝石蓝绿 · 晚霞利器",
      isMono: false,
      exposure: -0.05,
      temp: -0.02,
      tint: 0.04,
      contrast: 0.32,
      toe: 0.0,
      shoulder: 0.95,
      sat: 1.28,
      matrix: [
        1.12, -0.07, -0.03,
       -0.04,  1.1,  -0.03,
        0.02, -0.03,  1.1,
      ],
      shadowTint: [0.008, -0.006, 0.022],
      highlightTint: [0.016, -0.006, 0.008],
      grainMul: 0.35,
      halationMul: 0.32,
      halationColor: [1.0, 0.24, 0.2],
    },
    {
      id: "provia100f",
      name: "Neutral 100",
      cn: "纯净正片",
      badge: "100F",
      accent: "#6e9bd1",
      desc: "准确干净 · 清冷通透 · 建筑扫街",
      isMono: false,
      exposure: 0.0,
      temp: -0.03,
      tint: 0.0,
      contrast: 0.14,
      toe: 0.0,
      shoulder: 0.97,
      sat: 1.04,
      matrix: [
        1.01, -0.01, 0.0,
       -0.01,  1.01, 0.0,
        0.0,   0.01, 1.04,
      ],
      shadowTint: [-0.006, 0.002, 0.014],
      highlightTint: [0.0, 0.002, 0.008],
      grainMul: 0.38,
      halationMul: 0.25,
      halationColor: [1.0, 0.4, 0.24],
    },
    {
      id: "mono400",
      name: "Mono 400",
      cn: "经典银盐",
      badge: "BW",
      accent: "#c9c4bb",
      desc: "深邃黑位 · 硬朗银盐 · 街头纪实",
      isMono: true,
      exposure: 0.0,
      temp: 0.0,
      tint: 0.0,
      contrast: 0.34,
      toe: 0.004,
      shoulder: 0.96,
      sat: 0.0,
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      shadowTint: [0.0, 0.0, 0.0],
      highlightTint: [0.01, 0.006, 0.0],
      grainMul: 1.25,
      halationMul: 0.5,
      halationColor: [1.0, 0.96, 0.88],
    },
    {
      id: "hp5",
      name: "Silver 400",
      cn: "柔灰纪实",
      badge: "BW",
      accent: "#9e9c96",
      desc: "丰富灰阶 · 温和耐看 · 人文肖像",
      isMono: true,
      exposure: 0.04,
      temp: 0.0,
      tint: 0.0,
      contrast: 0.14,
      toe: 0.024,
      shoulder: 0.97,
      sat: 0.0,
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      shadowTint: [0.004, 0.002, 0.0],
      highlightTint: [0.012, 0.008, 0.0],
      grainMul: 1.0,
      halationMul: 0.38,
      halationColor: [1.0, 0.95, 0.86],
    },
    {
      id: "amber",
      name: "Vintage Amber",
      cn: "旧时暖棕",
      badge: "EXP",
      accent: "#b88255",
      desc: "轻柔褪色 · 暖茶高光 · 怀旧胶片",
      isMono: false,
      exposure: 0.03,
      temp: 0.14,
      tint: 0.02,
      contrast: 0.06,
      toe: 0.042,
      shoulder: 0.94,
      sat: 0.84,
      matrix: [
        1.05,  0.02, -0.02,
        0.02,  0.98, -0.02,
       -0.04,  0.01,  0.9,
      ],
      shadowTint: [0.022, 0.012, -0.008],
      highlightTint: [0.038, 0.02, -0.024],
      grainMul: 1.15,
      halationMul: 0.78,
      halationColor: [1.0, 0.42, 0.16],
    },
  ];

  /* 3 种扫描仪 / 暗房相纸预设（极轻柔微调，不再拉灰暗部！） */
  const SCANNERS = [
    {
      id: "noritsu",
      name: "Noritsu HS-1800",
      cn: "诺日士 · 通透清晰",
      contrast: 0.04,
      lift: 0.0,
      shadowTint: [0.0, 0.0, 0.0],
      highlightTint: [0.01, 0.005, -0.005],
      sat: 1.03,
    },
    {
      id: "frontier",
      name: "Frontier SP-3000",
      cn: "富士 SP · 清爽微青",
      contrast: 0.0,
      lift: 0.01,
      shadowTint: [-0.01, 0.012, 0.012],
      highlightTint: [0.004, 0.008, -0.002],
      sat: 0.99,
    },
    {
      id: "darkroom",
      name: "Darkroom Print",
      cn: "暗房相纸 · 深厚层次",
      contrast: 0.1,
      lift: 0.006,
      shadowTint: [0.004, 0.0, 0.008],
      highlightTint: [0.014, 0.008, -0.008],
      sat: 0.97,
    },
  ];

  const DEFAULT_RECIPE = {
    stock: "golden400",
    scanner: "noritsu",
    intensity: 1.0,
    exposure: 0.0,
    temp: 0.0,
    tint: 0.0,
    highlights: 0.0,
    shadows: 0.0,
    grain: 0.2,
    halation: 0.18,
    vignette: 0.12,
    fade: 0.0,
    dateStamp: false,
    frame: "none",
    ratio: "auto", // "auto" 保留原图画幅 | "3:4" | "4:3" | "1:1" | "2:3" | "16:9"
  };

  function getStock(id) {
    return STOCKS.find((s) => s.id === id) || STOCKS[0];
  }
  function getScanner(id) {
    return SCANNERS.find((s) => s.id === id) || SCANNERS[0];
  }

  const VERT_SRC = `
    attribute vec2 a_pos;
    attribute vec2 a_uv;
    varying vec2 v_uv;
    uniform float u_flipX;
    void main() {
      v_uv = vec2(u_flipX > 0.5 ? 1.0 - a_uv.x : a_uv.x, a_uv.y);
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;

  const FRAG_SRC = `
    precision highp float;
    varying vec2 v_uv;

    uniform sampler2D u_tex;
    uniform vec2 u_res;
    uniform vec4 u_crop;
    uniform float u_time;
    uniform float u_intensity;
    uniform float u_exposure;
    uniform float u_temp;
    uniform float u_tint;
    uniform float u_highlights;
    uniform float u_shadows;
    uniform float u_contrast;
    uniform float u_toe;
    uniform float u_shoulder;
    uniform float u_sat;
    uniform float u_isMono;
    uniform mat3 u_matrix;
    uniform vec3 u_shadowTint;
    uniform vec3 u_highlightTint;
    uniform float u_grain;
    uniform float u_halation;
    uniform vec3 u_halationColor;
    uniform float u_vignette;
    uniform float u_fade;

    float luma(vec3 c) {
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }

    vec3 srgbToLinear(vec3 c) {
      return pow(max(c, 0.0), vec3(2.2));
    }

    vec3 linearToSrgb(vec3 c) {
      return pow(max(c, 0.0), vec3(1.0 / 2.2));
    }

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float organicGrain(vec2 uv, float seed) {
      vec2 px = uv * u_res;
      float fine = hash(floor(px) + seed * 17.3);
      float med = hash(floor(px * 0.58) + seed * 31.7);
      return (fine * 0.68 + med * 0.32) - 0.5;
    }

    vec2 mapUv(vec2 uv) {
      return u_crop.xy + uv * u_crop.zw;
    }

    // 真实高光 Halation：仅对非常明亮的灯管/霓虹/太阳等高光生效，绝不污染白天树叶
    vec3 sampleHalation(vec2 uv, float amount) {
      if (amount <= 0.001) return vec3(0.0);
      vec2 texel = 1.0 / max(u_res, vec2(320.0));
      float r = mix(3.0, 9.5, clamp(amount * 0.6, 0.0, 1.0));
      vec3 acc = vec3(0.0);
      float total = 0.0;
      for (int i = 0; i < 8; i++) {
        float ang = float(i) * 0.78539816;
        vec2 dir = vec2(cos(ang), sin(ang));
        vec3 s1 = srgbToLinear(texture2D(u_tex, clamp(uv + dir * texel * r * 0.55, 0.0, 1.0)).rgb);
        vec3 s2 = srgbToLinear(texture2D(u_tex, clamp(uv + dir * texel * r * 1.15, 0.0, 1.0)).rgb);
        float w1 = smoothstep(0.82, 1.02, luma(s1));
        float w2 = smoothstep(0.86, 1.04, luma(s2)) * 0.55;
        acc += s1 * w1 + s2 * w2;
        total += 1.55;
      }
      float glow = luma(acc / max(total, 1.0));
      return u_halationColor * glow * amount * 0.55;
    }

    // 感知空间胶片 S 曲线（保护纯净深黑，中调自然立体，高光柔顺滚落）
    vec3 filmCurve(vec3 x, float contrastAmt, float toeSrgb, float shoulder) {
      vec3 c = clamp(x, 0.0, 1.0);
      // 正弦型温和 S 曲线：k > 0 增加反差，k < 0 柔化反差
      vec3 s = c - (contrastAmt * 0.14) * sin(c * 6.2831853);
      // 柔和肩部滚落（避免天空/云层死白生硬）
      s = mix(s, s * shoulder + (1.0 - shoulder) * 0.96, smoothstep(0.72, 1.0, c));
      // 极轻柔趾部抬黑位（纯感知空间，0.008 只抬 2/255，告别发灰脏雾！）
      float lift = clamp(toeSrgb, 0.0, 0.12);
      s = lift + s * (1.0 - lift);
      return clamp(s, 0.0, 1.0);
    }

    void main() {
      vec2 srcUv = mapUv(v_uv);
      vec3 origSrgb = texture2D(u_tex, clamp(srcUv, 0.0, 1.0)).rgb;
      vec3 lin = srgbToLinear(origSrgb);

      // 1. 光学曝光 EV（线性空间）
      lin *= exp2(u_exposure);

      // 2. 温和白平衡（线性空间）
      vec3 wb = vec3(
        1.0 + u_temp * 0.24 + u_tint * 0.06,
        1.0 - u_tint * 0.16,
        1.0 - u_temp * 0.24 + u_tint * 0.06
      );
      lin *= max(wb, vec3(0.35));

      // 3. 高光/暗部恢复
      float Y0 = luma(lin);
      float shMask = 1.0 - smoothstep(0.0, 0.3, Y0);
      float hiMask = smoothstep(0.38, 1.0, Y0);
      lin *= 1.0 + u_shadows * shMask * 0.6 + u_highlights * hiMask * 0.45;

      // 4. 高光红边 Halation 散射
      lin += sampleHalation(srcUv, u_halation);

      // 5. 胶片染料色彩矩阵（DIR 层间效应）
      vec3 filmedLin = u_isMono > 0.5
        ? vec3(dot(lin, vec3(0.299, 0.587, 0.114)))
        : max(u_matrix * lin, vec3(0.0));

      // 6. 转回感知 sRGB 空间再做曲线与分离色调（避免线性抬灰！）
      vec3 filmed = linearToSrgb(clamp(filmedLin, 0.0, 1.0));
      filmed = filmCurve(filmed, u_contrast, u_toe + u_fade * 0.08, u_shoulder);

      // 7. 钟形遮罩分离色调：让最深纯黑保持干净深邃，仅在中暗部与高光轻吻色偏
      float Y1 = luma(filmed);
      float shBell = smoothstep(0.03, 0.22, Y1) * (1.0 - smoothstep(0.28, 0.6, Y1));
      float hiBell = smoothstep(0.42, 0.92, Y1);
      filmed += u_shadowTint * shBell + u_highlightTint * hiBell;

      // 8. 饱和度
      float gY = luma(filmed);
      if (u_isMono > 0.5) {
        filmed = vec3(gY) + u_highlightTint * hiBell * 0.65 + u_shadowTint * shBell * 0.65;
      } else {
        filmed = mix(vec3(gY), filmed, u_sat);
      }

      vec3 outCol = clamp(filmed, 0.0, 1.0);

      // 9. 细腻密度响应有机银盐颗粒
      if (u_grain > 0.001) {
        float gEnv = mix(0.22, 1.0, clamp(4.0 * Y1 * (1.0 - Y1), 0.0, 1.0));
        float nR = organicGrain(v_uv, u_time);
        float nG = u_isMono > 0.5 ? nR : organicGrain(v_uv + 0.17, u_time + 1.3);
        float nB = u_isMono > 0.5 ? nR : organicGrain(v_uv + 0.31, u_time + 2.7);
        vec3 grainVec = mix(vec3(nR), vec3(nR, nG, nB), u_isMono > 0.5 ? 0.0 : 0.32);
        outCol += grainVec * u_grain * 0.075 * gEnv;
      }

      // 10. 极轻光学暗角
      if (u_vignette > 0.001) {
        vec2 dv = v_uv - 0.5;
        float dist = dot(dv, dv) * 2.0;
        float vig = 1.0 - clamp(dist, 0.0, 1.0) * u_vignette * 0.42;
        outCol *= vig;
      }

      vec3 finalCol = mix(origSrgb, clamp(outCol, 0.0, 1.0), clamp(u_intensity, 0.0, 1.0));
      gl_FragColor = vec4(clamp(finalCol, 0.0, 1.0), 1.0);
    }
  `;

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error("Shader compile error: " + log);
    }
    return sh;
  }

  function createRenderer(canvas) {
    const gl =
      canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false }) ||
      canvas.getContext("webgl", { preserveDrawingBuffer: true, antialias: false });
    if (!gl) return null;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error("Program link error: " + gl.getProgramInfoLog(prog));
    }

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const uvBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(prog, "a_pos");
    const aUv = gl.getAttribLocation(prog, "a_uv");

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const names = [
      "u_tex", "u_res", "u_crop", "u_time", "u_flipX", "u_intensity",
      "u_exposure", "u_temp", "u_tint", "u_highlights", "u_shadows",
      "u_contrast", "u_toe", "u_shoulder", "u_sat", "u_isMono", "u_matrix",
      "u_shadowTint", "u_highlightTint", "u_grain", "u_halation",
      "u_halationColor", "u_vignette", "u_fade",
    ];
    const u = {};
    names.forEach((n) => { u[n] = gl.getUniformLocation(prog, n); });

    function computeCrop(srcW, srcH, dstW, dstH) {
      const srcRatio = srcW / Math.max(1, srcH);
      const dstRatio = dstW / Math.max(1, dstH);
      if (srcRatio > dstRatio) {
        const w = dstRatio / srcRatio;
        return [(1 - w) * 0.5, 0, w, 1];
      }
      const h = srcRatio / dstRatio;
      return [0, (1 - h) * 0.5, 1, h];
    }

    function render(source, srcW, srcH, recipe, opts = {}) {
      const r = { ...DEFAULT_RECIPE, ...(recipe || {}) };
      const st = getStock(r.stock);
      const sc = getScanner(r.scanner);
      const flipX = opts.flipX ? 1.0 : 0.0;
      const time = opts.seed !== undefined ? opts.seed : 1.0;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);

      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.enableVertexAttribArray(aUv);
      gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1i(u.u_tex, 0);

      const crop = computeCrop(srcW, srcH, canvas.width, canvas.height);
      gl.uniform2f(u.u_res, canvas.width, canvas.height);
      gl.uniform4f(u.u_crop, crop[0], crop[1], crop[2], crop[3]);
      gl.uniform1f(u.u_time, time);
      gl.uniform1f(u.u_flipX, flipX);
      gl.uniform1f(u.u_intensity, r.intensity);
      gl.uniform1f(u.u_exposure, st.exposure + r.exposure);
      gl.uniform1f(u.u_temp, st.temp + r.temp);
      gl.uniform1f(u.u_tint, st.tint + r.tint);
      gl.uniform1f(u.u_highlights, r.highlights);
      gl.uniform1f(u.u_shadows, r.shadows);
      gl.uniform1f(u.u_contrast, st.contrast + sc.contrast);
      gl.uniform1f(u.u_toe, st.toe + sc.lift);
      gl.uniform1f(u.u_shoulder, st.shoulder);
      gl.uniform1f(u.u_sat, st.sat * sc.sat);
      gl.uniform1f(u.u_isMono, st.isMono ? 1.0 : 0.0);

      const m = st.matrix;
      gl.uniformMatrix3fv(
        u.u_matrix,
        false,
        new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]])
      );

      gl.uniform3f(
        u.u_shadowTint,
        st.shadowTint[0] + sc.shadowTint[0],
        st.shadowTint[1] + sc.shadowTint[1],
        st.shadowTint[2] + sc.shadowTint[2]
      );
      gl.uniform3f(
        u.u_highlightTint,
        st.highlightTint[0] + sc.highlightTint[0],
        st.highlightTint[1] + sc.highlightTint[1],
        st.highlightTint[2] + sc.highlightTint[2]
      );

      gl.uniform1f(u.u_grain, r.grain * st.grainMul);
      gl.uniform1f(u.u_halation, r.halation * st.halationMul);
      gl.uniform3f(u.u_halationColor, st.halationColor[0], st.halationColor[1], st.halationColor[2]);
      gl.uniform1f(u.u_vignette, r.vignette);
      gl.uniform1f(u.u_fade, r.fade);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    function dispose() {
      gl.deleteTexture(tex);
      gl.deleteBuffer(posBuf);
      gl.deleteBuffer(uvBuf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    }

    return { render, dispose, gl };
  }

  function ratioValue(ratioStr, srcW = 3, srcH = 4) {
    if (ratioStr === "auto") return Math.max(0.4, Math.min(2.4, srcW / Math.max(1, srcH)));
    const map = { "3:4": 3 / 4, "4:3": 4 / 3, "1:1": 1, "2:3": 2 / 3, "16:9": 16 / 9 };
    return map[ratioStr] || (srcW / Math.max(1, srcH));
  }

  function formatQuartzDate(ts) {
    const d = ts ? new Date(ts) : new Date();
    const yy = String(d.getFullYear()).slice(-2);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `'${yy} ${mm} ${dd}`;
  }

  function renderToCanvas(source, srcW, srcH, recipe, opts = {}) {
    const r = { ...DEFAULT_RECIPE, ...(recipe || {}) };
    const ratio = ratioValue(r.ratio, srcW, srcH);
    const maxEdge = opts.maxEdge || 3600;

    let outW, outH;
    if (srcW / Math.max(1, srcH) > ratio) {
      outH = Math.min(srcH, maxEdge);
      outW = Math.round(outH * ratio);
    } else {
      outW = Math.min(srcW, maxEdge);
      outH = Math.round(outW / ratio);
    }
    if (Math.max(outW, outH) > maxEdge) {
      const k = maxEdge / Math.max(outW, outH);
      outW = Math.round(outW * k);
      outH = Math.round(outH * k);
    }
    outW = Math.max(320, outW);
    outH = Math.max(320, outH);

    const glCanvas = document.createElement("canvas");
    glCanvas.width = outW;
    glCanvas.height = outH;
    const renderer = createRenderer(glCanvas);
    if (renderer) {
      renderer.render(source, srcW, srcH, r, {
        flipX: Boolean(opts.flipX),
        seed: opts.seed !== undefined ? opts.seed : 3.7,
      });
      renderer.dispose();
    } else {
      const c2 = glCanvas.getContext("2d");
      c2.drawImage(source, 0, 0, outW, outH);
    }

    if (r.dateStamp) {
      const ctx = glCanvas.getContext("2d");
      const fontSize = Math.max(22, Math.round(outW * 0.032));
      ctx.save();
      ctx.font = `700 ${fontSize}px "Courier New", ui-monospace, monospace`;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      const txt = opts.dateText || formatQuartzDate(opts.createdAt);
      const px = Math.round(outW * 0.94);
      const py = Math.round(outH * 0.945);
      ctx.shadowColor = "rgba(255, 92, 18, 0.85)";
      ctx.shadowBlur = Math.round(fontSize * 0.35);
      ctx.fillStyle = "rgba(255, 138, 48, 0.92)";
      ctx.fillText(txt, px, py);
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255, 224, 150, 0.85)";
      ctx.fillText(txt, px, py);
      ctx.restore();
    }

    if (r.frame === "thin" || r.frame === "polaroid") {
      const padSide = Math.round(outW * (r.frame === "polaroid" ? 0.055 : 0.028));
      const padTop = padSide;
      const padBottom = Math.round(outW * (r.frame === "polaroid" ? 0.19 : 0.028));
      const framed = document.createElement("canvas");
      framed.width = outW + padSide * 2;
      framed.height = outH + padTop + padBottom;
      const fctx = framed.getContext("2d");
      fctx.fillStyle = r.frame === "polaroid" ? "#f7f3eb" : "#faf7f2";
      fctx.fillRect(0, 0, framed.width, framed.height);
      fctx.drawImage(glCanvas, padSide, padTop);
      if (r.frame === "polaroid") {
        const st = getStock(r.stock);
        const capSize = Math.max(20, Math.round(outW * 0.03));
        fctx.fillStyle = "#5c534a";
        fctx.font = `600 ${capSize}px "STZhongsong", "Songti SC", Georgia, serif`;
        fctx.textAlign = "left";
        fctx.textBaseline = "middle";
        fctx.fillText(st.name, padSide + 6, outH + padTop + padBottom * 0.5);
        fctx.textAlign = "right";
        fctx.fillStyle = "#91867b";
        fctx.font = `600 ${Math.round(capSize * 0.78)}px ui-monospace, monospace`;
        fctx.fillText(formatQuartzDate(opts.createdAt), padSide + outW - 6, outH + padTop + padBottom * 0.5);
      }
      return framed;
    }

    return glCanvas;
  }

  return {
    STOCKS,
    SCANNERS,
    DEFAULT_RECIPE,
    getStock,
    getScanner,
    createRenderer,
    renderToCanvas,
    ratioValue,
    formatQuartzDate,
  };
})();
