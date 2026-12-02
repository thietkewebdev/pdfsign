/**
 * Browser demo shim when Tauri APIs are absent (screenshots / UI review).
 * Loaded only when window.__TAURI__ is missing.
 */
(function () {
  if (window.__TAURI__) return;

  const DEMO_PDF = (() => {
    // Minimal valid-ish PDF bytes (one blank page) as base64
    const b64 =
      "JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgMiAwIFIKPj4KZW5kb2JqCjIgMCBvYmoKPDwKL1R5cGUgL1BhZ2VzCi9LaWRzIFszIDAgUl0KL0NvdW50IDEKPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL1BhZ2UKL1BhcmVudCAyIDAgUgovTWVkaWFCb3ggWzAgMCA1OTUgODQyXQovQ29udGVudHMgNCAwIFIKL1Jlc291cmNlcyA8PAovRm9udCA8PAovRjEgNSAwIFI+Pj4+Cj4+CmVuZG9iago0IDAgb2JqCjw8Ci9MZW5ndGggNDQKPj4Kc3RyZWFtCkJUCi9GMSAyNCBUZgo1MCA3ODAgVGQKKFBERlNpZ24gZGVtbykgVGoKRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8Ci9UeXBlIC9Gb250Ci9TdWJ0eXBlIC9UeXBlMQovQmFzZUZvbnQgL0hlbHZldGljYQo+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAwNjQgMDAwMDAgbiAKMDAwMDAwMDEyMSAwMDAwMCBuIAowMDAwMDAwMjc0IDAwMDAwIG4gCjAwMDAwMDAzNjkgMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA2Ci9Sb290IDEgMCBSCj4+CnN0YXJ0eHJlZgo0NDYKJSVFT0YK";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  })();

  const settings = {
    level: "B-B",
    outputSuffix: "-da-ky",
    location: "Hà Nội",
    outputDir: "",
    tsaUrl: "http://timestamp.digicert.com",
    tsas: [
      { name: "DigiCert", url: "http://timestamp.digicert.com", enabled: true, verified: true },
      { name: "Sectigo", url: "http://timestamp.sectigo.com", enabled: true, verified: false },
    ],
    trustAnchors: [],
    lastModule: "/usr/lib/softhsm/libsofthsm2.so",
    lastSlot: 0,
    lastCertSerial: "01",
    templateId: "default",
  };

  const templates = [
    {
      id: "default",
      name: "Mặc định",
      lines: ["{cn}", "{org}", "{date}"],
      layout: "imageLeft",
      align: "left",
      accentColor: "#2563eb",
      textColor: "#111114",
      fontSize: null,
      dateFormat: "%d/%m/%Y %H:%M:%S",
      showBorder: true,
      showCheckIcon: true,
      sealImage: null,
      signatureImage: null,
    },
  ];

  function stampPdf(w = 220, h = 70) {
    // Return the demo PDF as a stand-in stamp preview
    return DEMO_PDF.slice();
  }

  const handlers = {
    get_settings: async () => structuredClone(settings),
    save_settings: async ({ settings: s }) => {
      Object.assign(settings, s);
    },
    config_path: async () => "%APPDATA%\\PDFSign",
    list_templates: async () => structuredClone(templates),
    save_template: async ({ template }) => {
      const t = { ...template, id: template.id || "tpl-" + Date.now() };
      const i = templates.findIndex((x) => x.id === t.id);
      if (i >= 0) templates[i] = t;
      else templates.push(t);
      return structuredClone(t);
    },
    delete_template: async ({ id }) => {
      const i = templates.findIndex((t) => t.id === id);
      if (i >= 0) templates.splice(i, 1);
    },
    set_template_image: async ({ id, slot, path }) => {
      const t = templates.find((x) => x.id === id);
      if (slot === "seal") t.sealImage = path;
      else t.signatureImage = path;
      return structuredClone(t);
    },
    template_preview: async () => stampPdf(),
    list_tokens: async () => [
      {
        path: "/usr/lib/softhsm/libsofthsm2.so",
        vendor: "SoftHSM",
        slots: [{ index: 0, label: "PDFSign SoftHSM", pinLocked: false, pinFinalTry: false }],
        error: null,
      },
    ],
    list_certs: async () => [
      {
        serial: "01",
        displayName: "Nguyễn Văn A · Công ty Demo",
        validTo: "2028-12-31",
        validNow: true,
        isCa: false,
      },
    ],
    page_count: async () => 2,
    read_pdf: async () => DEMO_PDF.slice(),
    cancel_sign: async () => {
      cancelled = true;
    },
    save_report: async () => {},
    list_pdfs: async () => Array.from({ length: 96 }, (_, i) => `C:/HoSo/Thang-12/hop-dong-${String(i + 1).padStart(3, "0")}.pdf`),
    inspect_files: async ({ paths }) =>
      paths.map((path, i) => ({
        path,
        pages: 2 + ((i * 7) % 23),
        size: 180000 + ((i * 7919) % 900000),
        signatures: i % 17 === 5 ? 1 : 0,
        error: null,
      })),
    sign_job: async ({ req }) => {
      cancelled = false;
      const inputs = req.job.inputs;
      const out = [];
      const step = Number(new URLSearchParams(location.search).get("speed")) || 90;
      for (let i = 0; i < inputs.length; i++) {
        if (cancelled) {
          inputs.slice(i).forEach((p) => out.push({ ok: false, input: p, output: null, level: null, signatures: 0, warnings: [], error: "đã dừng theo yêu cầu", millis: 0 }));
          break;
        }
        listeners["sign-progress"]?.({ payload: { done: i, total: inputs.length, current: inputs[i] } });
        await new Promise((r) => setTimeout(r, step));
        const bad = window.__demoFail && i % 23 === 7;
        const r = bad
          ? { ok: false, input: inputs[i], output: null, level: null, signatures: 0, warnings: [], error: "File PDF bị khóa bằng mật khẩu", millis: step }
          : { ok: true, input: inputs[i], output: inputs[i].replace(/\.pdf$/i, "-da-ky.pdf"), level: req.job.level, signatures: 1, warnings: [], error: null, millis: step * 9 };
        out.push(r);
        listeners["sign-file"]?.({ payload: { index: i, total: inputs.length, result: r } });
      }
      return out;
    },
    verify: async () => {
      const q = new URLSearchParams(location.search).get("verify");
      if (q === "invalid") {
        return [
          {
            kind: "signature",
            field: "Signature1",
            signer: "Nguyễn Văn A",
            signerCn: "Nguyễn Văn A",
            issuer: "Demo CA",
            claimedTime: new Date().toISOString(),
            timestampTime: null,
            timestampOk: false,
            integrity: false,
            coversWholeFile: true,
            chain: ["Nguyễn Văn A", "Demo CA"],
            trusted: false,
            certValidAtSigning: true,
            ltv: false,
            revocation: [],
            subFilter: "ETSI.CAdES.detached",
            level: "B-B",
            verdict: "invalid",
            notes: ["Nội dung PDF đã bị thay đổi sau khi ký."],
          },
        ];
      }
      return [
        {
          kind: "signature",
          field: "Signature1",
          signer: "Nguyễn Văn A",
          signerCn: "Nguyễn Văn A",
          issuer: "Demo CA",
          claimedTime: new Date().toISOString(),
          timestampTime: new Date().toISOString(),
          timestampOk: true,
          integrity: true,
          coversWholeFile: true,
          chain: ["Nguyễn Văn A", "Demo CA"],
          trusted: true,
          certValidAtSigning: true,
          ltv: true,
          revocation: [{ subject: "Nguyễn Văn A", status: "good", source: "OCSP" }],
          subFilter: "ETSI.CAdES.detached",
          level: "B-LT",
          verdict: "valid",
          notes: [],
        },
      ];
    },
    test_tsa: async () => "OK",
    take_pending_deep_link: async () => null,
  };

  const listeners = {};
  let cancelled = false;
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        if (!handlers[cmd]) throw { message: `demo: missing ${cmd}` };
        return handlers[cmd](args);
      },
    },
    event: {
      listen: async (name, cb) => {
        listeners[name] = cb;
        return () => delete listeners[name];
      },
    },
    dialog: {
      save: async () => "C:/Docs/bao-cao.csv",
      open: async (opts) => {
        if (opts?.directory) return "C:/HoSo/Thang-12";
        if (opts?.multiple) return ["C:/Docs/hop-dong.pdf", "C:/Docs/phu-luc.pdf"];
        if (String(opts?.filters?.[0]?.name || "").includes("PKCS")) return "/usr/lib/softhsm/libsofthsm2.so";
        if (String(opts?.filters?.[0]?.name || "").includes("Ảnh")) return null;
        if (String(opts?.filters?.[0]?.name || "").includes("Chứng")) return null;
        return "C:/Docs/hop-dong-da-ky.pdf";
      },
    },
    opener: {
      openPath: async () => {},
      revealItemInDir: async () => {},
    },
  };

  window.__pdfsignDemo = {
    /** Scenes for screenshots: empty | files | box | every | pin | progress | results | partial | verify-valid | verify-invalid | templates | settings */
    setScene: async (scene) => {
      const show = window.__pdfsignShowView;
      const sign = window.__pdfsignSign;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      if (scene === "empty") return show?.("sign");
      if (["files", "box", "every", "pin", "progress", "results", "partial"].includes(scene)) {
        show?.("sign");
        await sign.scanTokens().catch(() => {});
        await sign.addPaths(["C:/HoSo/Thang-12"]);
        const v = sign.getViewer();
        if (scene !== "files") {
          v.boxes = [{ id: 1, page: v.numPages || 1, x: 0.52, y: 0.42, w: 0.4, h: 0.12 }];
          v.selected = 1;
          if (scene !== "box") sign.setPageMode("every");
          v.drawBoxes();
          v.onChange?.(v.boxes);
        }
        if (scene === "pin") sign.openPinModal();
        if (scene === "progress" || scene === "results" || scene === "partial") {
          window.__demoFail = scene === "partial";
          sign.openPinModal();
          document.getElementById("pin").value = "1234";
          document.getElementById("pin-confirm").click();
          if (scene === "progress") await wait(3200);
          else while (document.getElementById("run-stats").hidden === false) await wait(200);
        }
        return;
      }
      if (scene === "verify-valid" || scene === "verify-invalid") {
        const url = new URL(location.href);
        url.searchParams.set("verify", scene === "verify-invalid" ? "invalid" : "valid");
        history.replaceState(null, "", url);
        show?.("verify");
        const { verifyPath } = await import("./verify.js");
        await verifyPath("C:/Docs/hop-dong-da-ky.pdf");
        return;
      }
      if (scene === "templates" || scene === "settings") show?.(scene);
    },
  };
})();
