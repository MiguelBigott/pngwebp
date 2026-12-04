"use strict";

const $ = (s) => document.querySelector(s);

async function api(ruta, datos) {
  const opciones = { headers: {  } };
  if (datos !== undefined) {
    opciones.method = "POST";
    opciones.headers["Content-Type"] = "application/json";
    opciones.body = JSON.stringify(datos);
  }
  const r = await fetch(ruta, opciones);
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(json.error ? tm(json.error) : t("errorInesperado"));
  return json;
}

let aviso_t;
function avisar(texto, esError) {
  const el = $("#aviso");
  el.textContent = texto;
  el.classList.toggle("error", !!esError);
  el.hidden = false;
  clearTimeout(aviso_t);
  aviso_t = setTimeout(() => (el.hidden = true), esError ? 7000 : 4000);
}

function peso(b) {
  const num = (n, d) => n.toLocaleString(localeActual(), { minimumFractionDigits: d, maximumFractionDigits: d });
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${num(b / 1024, b < 100 * 1024 ? 1 : 0)} KB`;
  return `${num(b / (1024 * 1024), 1)} MB`;
}

/* ---------------- Recibir imágenes ---------------- */

const esImagen = (nombre) => /\.(png|jpe?g)$/i.test(nombre);
const tamanoElegido = () => document.querySelector('input[name="tamano"]:checked')?.value || "original";

// subir manda cada imagen al servidor, una tras otra, con el tamaño elegido en ese momento.
let subiendo = Promise.resolve();
function subir(archivos) {
  const imagenes = archivos.filter((f) => esImagen(f.name));
  const omitidos = archivos.length - imagenes.length;
  if (!imagenes.length) {
    if (omitidos) avisar(t("soloPngJpg"), true);
    return;
  }
  const tamano = tamanoElegido();
  subiendo = subiendo.then(async () => {
    let bien = 0;
    const fallas = [];
    for (const f of imagenes) {
      try {
        const r = await fetch(`/api/agregar?nombre=${encodeURIComponent(f.name)}&tamano=${encodeURIComponent(tamano)}`,
          { method: "POST", headers: {  }, body: f });
        if (!r.ok) throw new Error(tm((await r.json().catch(() => ({}))).error) || f.name);
        bien++;
        refrescar();
      } catch (e) {
        fallas.push(e.message);
      }
    }
    const partes = [];
    if (bien) partes.push(bien === 1 ? t("enCamino1") : t("enCamino", { n: bien }));
    if (omitidos) partes.push(omitidos === 1 ? t("omitido1") : t("omitidos", { n: omitidos }));
    if (fallas.length) partes.push(fallas.length > 1 ? t("yMas", { primero: fallas[0], n: fallas.length - 1 }) : fallas[0]);
    avisar(partes.join(" "), fallas.length > 0 && !bien);
  });
}

// Lee una carpeta soltada, con sus subcarpetas.
async function archivosDeEntrada(entrada) {
  if (entrada.isFile) return [await new Promise((ok, mal) => entrada.file(ok, mal))];
  if (!entrada.isDirectory) return [];
  const lector = entrada.createReader();
  const hijos = [];
  for (;;) {
    const tanda = await new Promise((ok, mal) => lector.readEntries(ok, mal));
    if (!tanda.length) break;
    hijos.push(...tanda);
  }
  const listas = await Promise.all(hijos.map(archivosDeEntrada));
  return listas.flat();
}

// Arrastrar y soltar sobre toda la ventana.
let profundidad = 0;
const conArchivos = (ev) => [...(ev.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragenter", (ev) => {
  if (!conArchivos(ev)) return;
  ev.preventDefault();
  if (++profundidad === 1) { $("#arrastre").hidden = false; $("#soltar").classList.add("encima"); }
});
window.addEventListener("dragover", (ev) => {
  if (!conArchivos(ev)) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (ev) => {
  if (!conArchivos(ev)) return;
  if (--profundidad <= 0) { profundidad = 0; $("#arrastre").hidden = true; $("#soltar").classList.remove("encima"); }
});
window.addEventListener("drop", async (ev) => {
  if (!conArchivos(ev)) return;
  ev.preventDefault();
  profundidad = 0;
  $("#arrastre").hidden = true;
  $("#soltar").classList.remove("encima");
  const entradas = [...ev.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const archivos = entradas.length ? (await Promise.all(entradas.map(archivosDeEntrada))).flat() : [...ev.dataTransfer.files];
  subir(archivos);
});

$("#btn-archivos").addEventListener("click", () => $("#in-archivos").click());
$("#btn-carpeta").addEventListener("click", () => $("#in-carpeta").click());
for (const id of ["#in-archivos", "#in-carpeta"]) {
  $(id).addEventListener("change", (ev) => {
    subir([...ev.target.files]);
    ev.target.value = "";
  });
}

document.querySelectorAll('input[name="tamano"]').forEach((r) => r.addEventListener("change", () => {
  api("/api/tamano", { tamano: r.value }).catch((e) => avisar(e.message, true));
}));

/* ---------------- Las convertidas ---------------- */

function detalle(it) {
  switch (it.estado) {
    case "cola": return [t("enEspera", { peso: peso(it.antes) })];
    case "convirtiendo": return [t("convirtiendo", { peso: peso(it.antes) })];
    case "error": return [it.error ? tm(it.error) : t("noConvertir")];
    case "lista": {
      // El ahorro va en la etiqueta de al lado (−87 %); si pesa más, la etiqueta lo avisa.
      return [`${peso(it.antes)} → ${peso(it.despues)}`];
    }
  }
  return [""];
}

function boton(texto, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn";
  b.textContent = texto;
  b.addEventListener("click", fn);
  return b;
}

const ESTADO = { cola: "estCola", convirtiendo: "estConvirtiendo", error: "estError" };
const filas = new Map(); // id -> li

function pintarCola(cola) {
  const lista = $("#lista");
  const vivos = new Set();
  // Lo más reciente arriba.
  [...cola].reverse().forEach((it, i) => {
    vivos.add(it.id);
    let li = filas.get(it.id);
    if (!li) {
      li = $("#tpl-item").content.firstElementChild.cloneNode(true);
      filas.set(it.id, li);
    }
    if (lista.children[i] !== li) lista.insertBefore(li, lista.children[i] || null);

    li.className = `item ${it.estado}`;
    const img = li.querySelector(".mini img");
    const src = `/api/imagen?id=${it.id}&e=${it.estado === "lista" ? "webp" : "original"}`;
    if (img.getAttribute("src") !== src) img.src = src;
    const nombre = it.estado === "lista" ? it.salida : it.nombre;
    li.querySelector(".nombre").textContent = nombre;
    li.querySelector(".nombre").title = it.archivo || it.nombre;
    li.querySelector(".detalle").replaceChildren(...detalle(it).map((p) => {
      if (typeof p === "string") return p;
      const s = document.createElement("span");
      s.className = "mas";
      s.textContent = p.mas;
      return s;
    }));
    li.querySelector(".detalle2").textContent = it.estado === "lista" ? `${it.modo ? t("modo." + it.modo) : ""} · ${it.ancho} × ${it.alto}` : "";
    const est = li.querySelector(".est");
    let etiqueta = ESTADO[it.estado] ? t(ESTADO[it.estado]) : "", clase = it.estado, aviso = "";
    if (it.estado === "lista") {
      const dif = Math.round((1 - it.despues / it.antes) * 100);
      etiqueta = dif > 0 ? `−${dif} %` : `+${-dif} %`;
      if (dif <= 0) { clase = "mas"; aviso = t("pesaMas", { n: -dif }); }
    }
    est.className = `est ${clase}`;
    est.textContent = etiqueta;
    est.title = aviso;

    const acc = li.querySelector(".acciones");
    if (acc.dataset.firma !== it.estado + idiomaActual) {
      acc.dataset.firma = it.estado + idiomaActual;
      acc.replaceChildren();
      if (it.estado === "lista") acc.append(boton(t("mostrar"), () => api("/api/carpeta/abrir", { id: it.id })));
      if (it.estado === "error") acc.append(boton(t("reintentar"), () => api("/api/reintentar", { id: it.id }).then(refrescar)));
    }
  });
  for (const [id, li] of filas) {
    if (!vivos.has(id)) { li.remove(); filas.delete(id); }
  }
  $("#vacio").hidden = cola.length > 0;
  $("#btn-limpiar").hidden = !cola.some((it) => it.estado === "lista" || it.estado === "error");

  const listas = cola.filter((it) => it.estado === "lista");
  const antes = listas.reduce((s, it) => s + it.antes, 0);
  const despues = listas.reduce((s, it) => s + it.despues, 0);
  const total = $("#total");
  total.hidden = !listas.length || despues >= antes;
  if (!total.hidden) {
    const n = listas.length;
    // La frase va traducida y el peso ahorrado, en negrita, donde diga {peso}.
    const [antesPeso, despuesPeso] = t(n === 1 ? "total1" : "total", { n, pct: Math.round((1 - despues / antes) * 100), peso: "\u0000" }).split("\u0000");
    total.replaceChildren(antesPeso, Object.assign(document.createElement("b"), { textContent: peso(antes - despues) }), despuesPeso ?? "");
  }
  const pendientes = cola.filter((it) => it.estado === "cola" || it.estado === "convirtiendo").length;
  document.title = pendientes ? `PngWebp (${pendientes})` : "PngWebp";
}

$("#btn-limpiar").addEventListener("click", () => api("/api/limpiar", {}).then(refrescar));

/* ---------------- Carpeta y motor ---------------- */

function pintarConfig(cfg, primera) {
  const r = $("#ruta-destino");
  r.textContent = cfg.carpeta;
  r.title = cfg.carpeta;
  if (primera) {
    const radio = document.querySelector(`input[name="tamano"][value="${cfg.tamano}"]`);
    (radio || document.querySelector('input[name="tamano"][value="original"]')).checked = true;
  }
}

function pintarMotor(m) {
  const v = $("#ver-motor");
  v.textContent = m.listo ? (m.version || t("instalado")) : t("noEncontrado");
  v.classList.toggle("falta", !m.listo);
  $("#motor-falta").hidden = m.listo;
}

$("#btn-cambiar-carpeta").addEventListener("click", async (e) => {
  e.currentTarget.disabled = true;
  try {
    const r = await api("/api/carpeta/elegir", {});
    $("#ruta-destino").textContent = r.carpeta;
    if (r.cambiada) avisar(t("carpetaNueva"));
  } finally {
    e.currentTarget.disabled = false;
  }
});
$("#btn-abrir-carpeta").addEventListener("click", () => api("/api/carpeta/abrir", {}));

/* ---------------- Barras de desplazamiento al estilo macOS ----------------
   Se ven mientras algo se desplaza o con el mouse junto a su borde derecho. */

const DESPLAZABLES = ".panel.nuevas, .lista";
const ocultarBarra = new WeakMap();
function mostrarBarra(n) {
  n.classList.add("desplazando");
  clearTimeout(ocultarBarra.get(n));
  ocultarBarra.set(n, setTimeout(() => n.classList.remove("desplazando"), 900));
}
document.addEventListener("scroll", (ev) => {
  if (ev.target instanceof Element && ev.target.matches(DESPLAZABLES)) mostrarBarra(ev.target);
}, true);
document.addEventListener("mousemove", (ev) => {
  const n = ev.target.closest?.(DESPLAZABLES);
  if (!n || n.scrollHeight <= n.clientHeight) return;
  if (ev.clientX >= n.getBoundingClientRect().right - 16) mostrarBarra(n);
}, { passive: true });

/* ---------------- Modo claro / oscuro ----------------
   Oscuro por defecto (tema.js lo aplica antes de pintar). Al cambiar, el modo nuevo se abre en un
   círculo desde el botón; la página anterior se queda quieta y solo se apaga un poco cuando llega
   la noche. El sol y la luna se cambian al terminar. */

const temaActual = () => (document.documentElement.dataset.tema === "oscuro" ? "oscuro" : "claro");

function textoBotonTema() {
  const b = $("#btn-tema");
  const texto = t(temaActual() === "oscuro" ? "tema.aClaro" : "tema.aOscuro");
  b.title = texto;
  b.setAttribute("aria-label", texto);
}

function ponerTema(tema) {
  document.documentElement.dataset.tema = tema;
  try { localStorage.setItem("pw.tema", tema); } catch { /* sin almacenamiento */ }
  textoBotonTema();
}
const iconoTema = () => { $("#btn-tema").dataset.icono = temaActual() === "oscuro" ? "sol" : "luna"; };
iconoTema();
textoBotonTema();

let temaEnCurso = false;
$("#btn-tema").addEventListener("click", () => {
  // Un clic durante el cambio se ignora: si no, el anterior se corta a medias.
  if (temaEnCurso) return;
  const nuevo = temaActual() === "oscuro" ? "claro" : "oscuro";
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !document.startViewTransition) {
    ponerTema(nuevo);
    iconoTema();
    return;
  }
  const r = $("#btn-tema").getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  // El círculo termina un 10 % más allá de la esquina más lejana, para cubrirla antes del final.
  const radio = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) * 1.1;
  temaEnCurso = true;
  const transicion = document.startViewTransition(() => ponerTema(nuevo));
  transicion.ready.then(() => {
    const opciones = { duration: 460, easing: "cubic-bezier(.6, 0, .3, 1)" };
    document.documentElement.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radio}px at ${x}px ${y}px)`] },
      { ...opciones, pseudoElement: "::view-transition-new(root)" });
    if (nuevo === "oscuro") {
      document.documentElement.animate({ filter: ["brightness(1)", "brightness(.72)"] }, { ...opciones, pseudoElement: "::view-transition-old(root)" });
    }
  }).catch(() => {});
  transicion.finished.then(iconoTema, iconoTema).finally(() => { temaEnCurso = false; });
});

/* ---------------- Ciclo ---------------- */

let primera = true;
async function refrescar() {
  try {
    const e = await api("/api/estado");
    // Idioma: el que esté elegido en Codex (si cambia allí, la app cambia sola).
    if (e.idioma !== idiomaActual || primera) {
      aplicarIdioma(e.idioma);
      textoBotonTema();
      $("#version").textContent = t("version", { version: e.version });
      document.body.classList.remove("cargando");
    }
    pintarConfig(e.config, primera);
    pintarMotor(e.motor);
    pintarCola(e.cola);
    primera = false;
  } catch {
    /* el servidor puede estar cerrándose */
  }
}

refrescar();
setInterval(refrescar, 700);

/* ---------------- Ventana (solo dentro de la app, no en un navegador) ---------------- */

if (typeof window.caArrastrar === "function") {
  $("#controles").hidden = false;
  const barra = $("#barra");
  const interactivo = "button, a, input, select, textarea";
  barra.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0 || ev.detail > 1 || ev.target.closest(interactivo)) return;
    window.caArrastrar();
  });
  const actualizarMaximizada = async () => {
    const max = await window.caMaximizada();
    document.body.classList.toggle("maximizada", max);
    $("#btn-max").setAttribute("aria-label", t(max ? "restaurar" : "maximizar"));
    $("#btn-max").title = t(max ? "restaurar" : "maximizar");
  };
  barra.addEventListener("dblclick", (ev) => {
    if (!ev.target.closest(interactivo)) window.caMaximizar().then(actualizarMaximizada);
  });
  document.querySelectorAll(".redim").forEach((r) => r.addEventListener("mousedown", (ev) => {
    if (ev.button === 0) window.caRedimensionar(r.dataset.borde);
  }));
  $("#btn-min").addEventListener("click", () => window.caMinimizar());
  $("#btn-max").addEventListener("click", () => window.caMaximizar().then(actualizarMaximizada));
  $("#btn-cerrar").addEventListener("click", () => window.caCerrar());
  window.addEventListener("resize", actualizarMaximizada);
  actualizarMaximizada();
  // Como en macOS: con la ventana en segundo plano, el semáforo se pone gris.
  const actualizarActiva = () => document.body.classList.toggle("inactiva", !document.hasFocus());
  window.addEventListener("focus", actualizarActiva);
  window.addEventListener("blur", actualizarActiva);
  actualizarActiva();
} else {
  document.querySelectorAll(".redim").forEach((r) => r.remove());
}

// Si el servidor no responde, la interfaz se muestra igual (en español).
setTimeout(() => document.body.classList.remove("cargando"), 2000);
