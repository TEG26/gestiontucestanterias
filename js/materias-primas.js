import { db } from "./firebase-config.js";
import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  runTransaction,
  onSnapshot,
  query,
  orderBy,
  limit,
  getDocs,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import {
  esChapa,
  formatoMetros,
  resumenChapa,
  detalleParaIA,
  nombreSugeridoChapa,
  medidasDesdeNombre
} from "./elementos-util.js";

import { obtenerConfig } from "./config-app.js";
import { leerFacturaCompra, hayClaveIA } from "./ia-claude.js";

const materiasPrimasRef = collection(db, "materiasPrimas");
const movimientosCompraRef = collection(db, "movimientosCompra");
const proveedoresRef = collection(db, "proveedores");

const TASA_IVA = 0.21; // IVA general Argentina.

// Caches locales: evitan reconsultar Firestore para armar los <select> y
// para mostrar nombres (elemento/proveedor) en la tabla de compras.
let materialesCache = [];
let proveedoresCache = [];
let comprasCache = [];

const formatoNumero = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });
const formatoMoneda = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 2
});
const formatoFecha = new Intl.DateTimeFormat("es-AR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric"
});

// =====================================================================
// Elementos
// =====================================================================

const tablaMaterialesBody = document.getElementById("tabla-materiales-body");
const inputBuscadorElementos = document.getElementById("elementos-buscador");

function renderTablaMateriales() {
  const texto = inputBuscadorElementos.value.trim().toLowerCase();
  const materiales = texto ? materialesCache.filter((m) => m.nombre.toLowerCase().includes(texto)) : materialesCache;

  if (materiales.length === 0) {
    tablaMaterialesBody.innerHTML = `<tr><td colspan="5" class="fila-vacia">${
      texto ? "No hay elementos que coincidan con la búsqueda." : "Todavía no cargaste ningún elemento."
    }</td></tr>`;
    return;
  }
  tablaMaterialesBody.innerHTML = materiales
    .map(
      (m) => `
      <tr>
        <td>${escapeHtml(m.nombre)}${
          esChapa(m) ? `<span class="detalle-chapa">${escapeHtml(resumenChapa(m))}</span>` : ""
        }</td>
        <td>${escapeHtml(m.unidad)}</td>
        <td class="col-numero">${formatoNumero.format(m.stockActual || 0)}</td>
        <td class="col-numero">${m.ultimoCostoNeto ? formatoMoneda.format(m.ultimoCostoNeto) : "—"}</td>
        <td class="col-acciones">
          <button type="button" class="boton-accion-fila" data-editar-elemento="${m.id}">Editar</button>
          <button type="button" class="boton-accion-fila peligro" data-eliminar-elemento="${m.id}">Eliminar</button>
        </td>
      </tr>`
    )
    .join("");
}
inputBuscadorElementos.addEventListener("input", renderTablaMateriales);

function opcionesElementos() {
  return (
    '<option value="" disabled selected>Elegir elemento...</option>' +
    materialesCache
      .map((m) => `<option value="${m.id}">${escapeHtml(m.nombre)} (${escapeHtml(m.unidad)})</option>`)
      .join("")
  );
}

// Refresca las opciones de los <select> de elemento en las líneas de
// compra ya abiertas, sin perder lo que ya estaba elegido en cada una.
function refrescarSelectsLineasCompra() {
  document.querySelectorAll(".linea-elemento").forEach((select) => {
    const valorPrevio = select.value;
    select.innerHTML = opcionesElementos();
    if (materialesCache.some((m) => m.id === valorPrevio)) select.value = valorPrevio;
  });
}

onSnapshot(query(materiasPrimasRef, orderBy("nombre")), (snapshot) => {
  materialesCache = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
  renderTablaMateriales();
  refrescarSelectsLineasCompra();
  renderTablaCompras();
});

function nombreMaterial(materiaId) {
  const material = materialesCache.find((m) => m.id === materiaId);
  return material ? material.nombre : "(elemento eliminado)";
}

// ---------- Modal: nuevo/editar elemento ----------
// Un elemento puede ser "general" (pintura, tornillos…) o "chapa". Las
// chapas guardan sus medidas (lado A, lado B en metros y calibre) y se
// cargan por unidad (chapa entera), así el sistema y Claude saben el
// tamaño real de cada chapa para calcular rendimientos.

const modalNuevaMateria = document.getElementById("modal-nueva-materia");
const formNuevaMateria = document.getElementById("form-nueva-materia");
const errorNuevaMateria = document.getElementById("error-nueva-materia");
const inputNuevaMateriaNombre = document.getElementById("nueva-materia-nombre");
const inputNuevaMateriaUnidad = document.getElementById("nueva-materia-unidad");
const tituloModalMateria = document.getElementById("titulo-modal-materia");
const btnGuardarMateria = document.getElementById("btn-guardar-materia");
const radiosTipoElemento = Array.from(document.querySelectorAll('input[name="tipo-elemento"]'));
const bloqueChapa = document.getElementById("bloque-chapa");
const campoUnidad = document.getElementById("campo-unidad");
const avisoUnidadChapa = document.getElementById("aviso-unidad-chapa");
const inputLadoA = document.getElementById("chapa-lado-a");
const inputLadoB = document.getElementById("chapa-lado-b");
const inputCalibre = document.getElementById("chapa-calibre");
const svgChapa = document.getElementById("chapa-dibujo");
const resumenChapaEl = document.getElementById("chapa-resumen");

const UNIDAD_CHAPA = "unidad";

let editandoMateriaId = null;
let ultimoNombreSugerido = "";
// Si el elemento que se edita ya tiene movimientos en otra unidad
// (stock, compras o recetas), la unidad NO se cambia para no mezclar
// cantidades viejas con nuevas: se guardan solo las medidas.
let unidadBloqueada = null; // string con la unidad a mantener, o null

function tipoElegido() {
  return (radiosTipoElemento.find((r) => r.checked) || {}).value || "general";
}

function setTipo(tipo) {
  radiosTipoElemento.forEach((r) => (r.checked = r.value === tipo));
  actualizarVistaTipo();
}

function esUnidadPorPieza(unidad) {
  return /^(u|un|unid|unidad|unidades|chapa|chapas)\.?$/i.test((unidad || "").trim());
}

function leerMedidasChapa() {
  return {
    ladoA: parseFloat(inputLadoA.value),
    ladoB: parseFloat(inputLadoB.value),
    calibre: inputCalibre.value.replace(/#/g, "").trim()
  };
}

function actualizarVistaTipo() {
  const chapa = tipoElegido() === "chapa";
  bloqueChapa.hidden = !chapa;
  campoUnidad.hidden = chapa;
  inputNuevaMateriaNombre.placeholder = chapa ? "Se completa solo con las medidas" : "Ej: Pintura en polvo negra";
  if (chapa) {
    avisoUnidadChapa.hidden = false;
    avisoUnidadChapa.innerHTML = unidadBloqueada
      ? `Este elemento ya tiene movimientos (stock, compras o recetas) medidos en <strong>${escapeHtml(
          unidadBloqueada
        )}</strong>: se guardan las medidas pero la unidad se mantiene, para no mezclar cantidades. Si querés manejarla por chapa entera, creá un elemento nuevo de tipo chapa.`
      : "Las chapas se cargan <strong>por unidad</strong> (chapa entera). Las medidas le sirven al sistema para calcular rendimientos.";
    avisoUnidadChapa.className = "aviso-unidad-chapa" + (unidadBloqueada ? " bloqueada" : "");
    actualizarChapa();
  } else {
    avisoUnidadChapa.hidden = true;
  }
}

// Dibujo de la chapa: rectángulo proporcional a A×B, con cotas de A
// (abajo) y B (a la derecha) y el espesor (calibre) señalado en el canto.
function dibujarChapa({ ladoA, ladoB, calibre }) {
  // Distribución: cota A arriba, cota B a la izquierda y el calibre
  // (espesor) señalado desde el canto inferior derecho, abajo.
  const A = ladoA > 0 ? ladoA : 1;
  const B = ladoB > 0 ? ladoB : 2;
  const relacion = Math.min(2.6, Math.max(0.4, A / B));
  const maxW = 140, maxH = 116;
  let w = maxW, h = maxW / relacion;
  if (h > maxH) { h = maxH; w = maxH * relacion; }
  const x0 = 50 + (maxW - w) / 2, y0 = 36 + (maxH - h) / 2;
  const x1 = x0 + w, y1 = y0 + h;
  const esp = 5; // canto (espesor) exagerado para que se vea
  const textoA = ladoA > 0 ? `A = ${formatoMetros(ladoA)} m` : "A";
  const textoB = ladoB > 0 ? `B = ${formatoMetros(ladoB)} m` : "B";
  const textoCal = calibre ? `Calibre #${calibre}` : "Calibre";
  const flecha = (xa, ya, xb, yb) =>
    `<line x1="${xa}" y1="${ya}" x2="${xb}" y2="${yb}" class="cota" marker-start="url(#flecha)" marker-end="url(#flecha)"/>`;
  const yCotaA = y0 - 12;
  const xCotaB = x0 - 14;
  const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  const cx = x1 + esp / 2, cy = y1 + esp / 2; // punto del canto
  svgChapa.innerHTML = `
    <defs>
      <marker id="flecha" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M0,1 L9,5 L0,9 z" class="punta"/>
      </marker>
    </defs>
    <polygon points="${x0},${y1} ${x1},${y1} ${x1 + esp},${y1 + esp} ${x0 + esp},${y1 + esp}" class="canto"/>
    <polygon points="${x1},${y0} ${x1 + esp},${y0 + esp} ${x1 + esp},${y1 + esp} ${x1},${y1}" class="canto"/>
    <rect x="${x0}" y="${y0}" width="${w}" height="${h}" class="cara"/>
    <line x1="${x0}" y1="${y0 - 3}" x2="${x0}" y2="${yCotaA - 4}" class="auxiliar"/>
    <line x1="${x1}" y1="${y0 - 3}" x2="${x1}" y2="${yCotaA - 4}" class="auxiliar"/>
    ${flecha(x0, yCotaA, x1, yCotaA)}
    <text x="${xm}" y="${yCotaA - 6}" text-anchor="middle" class="texto-cota">${escapeHtml(textoA)}</text>
    <line x1="${x0 - 3}" y1="${y0}" x2="${xCotaB - 4}" y2="${y0}" class="auxiliar"/>
    <line x1="${x0 - 3}" y1="${y1}" x2="${xCotaB - 4}" y2="${y1}" class="auxiliar"/>
    ${flecha(xCotaB, y0, xCotaB, y1)}
    <text x="${xCotaB - 6}" y="${ym}" text-anchor="middle" class="texto-cota" transform="rotate(-90 ${xCotaB - 6} ${ym})">${escapeHtml(textoB)}</text>
    <circle cx="${cx}" cy="${cy}" r="2.2" class="punto-guia"/>
    <polyline points="${cx},${cy} ${cx + 14},${y1 + esp + 22} 226,${y1 + esp + 22}" class="guia" fill="none"/>
    <text x="226" y="${y1 + esp + 36}" text-anchor="end" class="texto-calibre">${escapeHtml(textoCal)} (espesor de la chapa)</text>
  `;
}

function actualizarChapa() {
  const medidas = leerMedidasChapa();
  dibujarChapa(medidas);
  const area = medidas.ladoA > 0 && medidas.ladoB > 0 ? medidas.ladoA * medidas.ladoB : null;
  resumenChapaEl.textContent = area
    ? `Superficie de cada chapa: ${formatoMetros(area)} m²`
    : "Completá las dos medidas y el calibre.";
  // Nombre automático mientras la persona no lo haya escrito a mano.
  const sugerido = nombreSugeridoChapa(medidas.ladoA, medidas.ladoB, medidas.calibre);
  const actual = inputNuevaMateriaNombre.value.trim();
  if (sugerido && (!actual || actual === ultimoNombreSugerido)) {
    inputNuevaMateriaNombre.value = sugerido;
    ultimoNombreSugerido = sugerido;
  }
}

radiosTipoElemento.forEach((r) => r.addEventListener("change", actualizarVistaTipo));
[inputLadoA, inputLadoB, inputCalibre].forEach((el) => el.addEventListener("input", actualizarChapa));

function limpiarCamposChapa() {
  inputLadoA.value = "";
  inputLadoB.value = "";
  inputCalibre.value = "";
}

document.getElementById("btn-abrir-nueva-materia").addEventListener("click", () => {
  editandoMateriaId = null;
  unidadBloqueada = null;
  ultimoNombreSugerido = "";
  formNuevaMateria.reset();
  limpiarCamposChapa();
  errorNuevaMateria.hidden = true;
  tituloModalMateria.textContent = "Nuevo elemento";
  btnGuardarMateria.textContent = "Crear";
  setTipo("general");
  abrirModal(modalNuevaMateria);
});

// ¿El elemento ya se usa en alguna receta de producto o en un conjunto?
async function elementoEnUso(materiaId) {
  const [productos, modulos] = await Promise.all([
    getDocs(collection(db, "productos")),
    getDocs(collection(db, "modulos"))
  ]);
  const enReceta = productos.docs.some((d) => (d.data().receta || []).some((r) => r.materiaId === materiaId));
  const enConjunto = modulos.docs.some((d) =>
    (d.data().composicion || []).some((c) => c.tipo === "elemento" && c.refId === materiaId)
  );
  return enReceta || enConjunto;
}

tablaMaterialesBody.addEventListener("click", async (e) => {
  const idEditar = e.target.dataset.editarElemento;
  const idEliminar = e.target.dataset.eliminarElemento;

  if (idEditar) {
    const material = materialesCache.find((m) => m.id === idEditar);
    if (!material) return;
    editandoMateriaId = idEditar;
    ultimoNombreSugerido = "";
    formNuevaMateria.reset();
    inputNuevaMateriaNombre.value = material.nombre;
    inputNuevaMateriaUnidad.value = material.unidad;
    errorNuevaMateria.hidden = true;
    tituloModalMateria.textContent = "Editar elemento";
    btnGuardarMateria.textContent = "Guardar cambios";

    // Medidas: las guardadas o, si no hay, las que se puedan leer del nombre.
    const medidas = esChapa(material) ? material.chapa : medidasDesdeNombre(material.nombre);
    inputLadoA.value = medidas.ladoA ?? "";
    inputLadoB.value = medidas.ladoB ?? "";
    inputCalibre.value = medidas.calibre ?? "";

    unidadBloqueada = null;
    if (!esUnidadPorPieza(material.unidad)) {
      const tieneMovimientos =
        (material.stockActual || 0) !== 0 || !!material.ultimoCostoNeto || (await elementoEnUso(material.id).catch(() => true));
      if (tieneMovimientos) unidadBloqueada = material.unidad;
    }
    setTipo(esChapa(material) ? "chapa" : "general");
    abrirModal(modalNuevaMateria);
  }

  if (idEliminar) {
    const material = materialesCache.find((m) => m.id === idEliminar);
    if (!material) return;
    if ((material.stockActual || 0) !== 0) {
      alert(
        `No se puede eliminar "${material.nombre}" porque todavía tiene stock (${formatoNumero.format(
          material.stockActual
        )} ${material.unidad}). Para eliminarlo, primero el stock tiene que quedar en 0.`
      );
      return;
    }
    if (!confirm(`¿Eliminar el elemento "${material.nombre}"? Esta acción no se puede deshacer.`)) return;
    deleteDoc(doc(materiasPrimasRef, idEliminar)).catch((error) => {
      console.error(error);
      alert("No se pudo eliminar el elemento. Probá de nuevo.");
    });
  }
});

formNuevaMateria.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorNuevaMateria.hidden = true;
  const mostrarError = (texto) => {
    errorNuevaMateria.textContent = texto;
    errorNuevaMateria.hidden = false;
  };

  const tipo = tipoElegido();
  const nombre = inputNuevaMateriaNombre.value.trim();
  let unidad;
  let chapa = null;

  if (tipo === "chapa") {
    const medidas = leerMedidasChapa();
    if (!(medidas.ladoA > 0) || !(medidas.ladoB > 0)) return mostrarError("Ingresá las longitudes A y B de la chapa (en metros).");
    if (!medidas.calibre) return mostrarError("Ingresá el calibre de la chapa (ej. 22).");
    if (medidas.ladoA > 20 || medidas.ladoB > 20) {
      return mostrarError("Las longitudes van en metros (ej. 1 y 2 para una chapa de 1x2 m). Revisá que no estén en cm o mm.");
    }
    chapa = { ladoA: medidas.ladoA, ladoB: medidas.ladoB, calibre: medidas.calibre };
    unidad = unidadBloqueada || UNIDAD_CHAPA;
  } else {
    unidad = inputNuevaMateriaUnidad.value.trim();
    if (!unidad) return mostrarError("Ingresá la unidad de medida.");
  }
  if (!nombre) return mostrarError("Ingresá el nombre del elemento.");

  const datos = { nombre, unidad, tipo, chapa, actualizadoEn: serverTimestamp() };

  deshabilitarForm(formNuevaMateria, true);
  try {
    if (editandoMateriaId) {
      await updateDoc(doc(materiasPrimasRef, editandoMateriaId), datos);
    } else {
      await addDoc(materiasPrimasRef, {
        ...datos,
        stockActual: 0,
        activo: true,
        creadoEn: serverTimestamp()
      });
    }
    cerrarModal(modalNuevaMateria);
  } catch (error) {
    console.error(error);
    mostrarError("No se pudo guardar el elemento. Probá de nuevo.");
  } finally {
    deshabilitarForm(formNuevaMateria, false);
  }
});

// =====================================================================
// Proveedores
// =====================================================================

const selectCompraProveedor = document.getElementById("compra-proveedor");
const listaProveedores = document.getElementById("lista-proveedores");
const modalProveedores = document.getElementById("modal-nuevo-proveedor");
const formNuevoProveedor = document.getElementById("form-nuevo-proveedor");
const errorNuevoProveedor = document.getElementById("error-nuevo-proveedor");
const inputNuevoProveedorNombre = document.getElementById("nuevo-proveedor-nombre");
const etiquetaFormProveedor = document.getElementById("form-proveedor-etiqueta");
const btnGuardarProveedor = document.getElementById("btn-guardar-proveedor");
const btnCancelarEdicionProveedor = document.getElementById("btn-cancelar-edicion-proveedor");

let editandoProveedorId = null;

// Proveedor leído de una factura que todavía no existe en la base:
// se muestra como opción en el formulario y se crea recién al
// registrar la compra (si se cancela, no queda nada cargado).
const VALOR_PROVEEDOR_NUEVO = "__nuevo__";
let proveedorPendiente = null; // { nombre, cuit } o null

function renderSelectCompraProveedor(proveedores) {
  const valorPrevio = selectCompraProveedor.value;
  selectCompraProveedor.innerHTML =
    '<option value="" disabled selected>Elegir proveedor...</option>' +
    (proveedorPendiente
      ? `<option value="${VALOR_PROVEEDOR_NUEVO}">➕ Nuevo: ${escapeHtml(proveedorPendiente.nombre)} (se crea al registrar)</option>`
      : "") +
    proveedores.map((p) => `<option value="${p.id}">${escapeHtml(p.nombre)}</option>`).join("");
  if (proveedores.some((p) => p.id === valorPrevio) || (valorPrevio === VALOR_PROVEEDOR_NUEVO && proveedorPendiente)) {
    selectCompraProveedor.value = valorPrevio;
  }
}

function renderListaProveedores(proveedores) {
  if (proveedores.length === 0) {
    listaProveedores.innerHTML = '<li class="fila-vacia">Todavía no hay proveedores cargados.</li>';
    return;
  }
  listaProveedores.innerHTML = proveedores
    .map(
      (p) => `
      <li>
        <span>${escapeHtml(p.nombre)}</span>
        <span class="acciones-fila">
          <button type="button" class="boton-accion-fila" data-editar-proveedor="${p.id}">Editar</button>
          <button type="button" class="boton-accion-fila peligro" data-eliminar-proveedor="${p.id}">Eliminar</button>
        </span>
      </li>`
    )
    .join("");
}

onSnapshot(query(proveedoresRef, orderBy("nombre")), (snapshot) => {
  proveedoresCache = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
  renderSelectCompraProveedor(proveedoresCache);
  renderListaProveedores(proveedoresCache);
  renderTablaCompras();
});

function nombreProveedor(proveedorId) {
  const proveedor = proveedoresCache.find((p) => p.id === proveedorId);
  return proveedor ? proveedor.nombre : "(proveedor eliminado)";
}

function resetearFormProveedor() {
  editandoProveedorId = null;
  formNuevoProveedor.reset();
  errorNuevoProveedor.hidden = true;
  etiquetaFormProveedor.textContent = "Nuevo proveedor";
  btnGuardarProveedor.textContent = "Crear";
  btnCancelarEdicionProveedor.hidden = true;
}

document.getElementById("btn-abrir-nuevo-proveedor").addEventListener("click", () => {
  resetearFormProveedor();
  abrirModal(modalProveedores);
});

btnCancelarEdicionProveedor.addEventListener("click", resetearFormProveedor);

listaProveedores.addEventListener("click", (e) => {
  const idEditar = e.target.dataset.editarProveedor;
  const idEliminar = e.target.dataset.eliminarProveedor;

  if (idEditar) {
    const proveedor = proveedoresCache.find((p) => p.id === idEditar);
    if (!proveedor) return;
    editandoProveedorId = idEditar;
    inputNuevoProveedorNombre.value = proveedor.nombre;
    errorNuevoProveedor.hidden = true;
    etiquetaFormProveedor.textContent = "Editar proveedor";
    btnGuardarProveedor.textContent = "Guardar cambios";
    btnCancelarEdicionProveedor.hidden = false;
    inputNuevoProveedorNombre.focus();
  }

  if (idEliminar) {
    const proveedor = proveedoresCache.find((p) => p.id === idEliminar);
    if (!proveedor) return;
    if (!confirm(`¿Eliminar el proveedor "${proveedor.nombre}"? Las compras ya registradas no se modifican.`))
      return;
    deleteDoc(doc(proveedoresRef, idEliminar)).catch((error) => {
      console.error(error);
      alert("No se pudo eliminar el proveedor. Probá de nuevo.");
    });
    if (editandoProveedorId === idEliminar) resetearFormProveedor();
  }
});

formNuevoProveedor.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorNuevoProveedor.hidden = true;
  const nombre = inputNuevoProveedorNombre.value.trim();
  if (!nombre) return;

  deshabilitarForm(formNuevoProveedor, true);
  try {
    if (editandoProveedorId) {
      await updateDoc(doc(proveedoresRef, editandoProveedorId), { nombre });
    } else {
      await addDoc(proveedoresRef, { nombre, activo: true, creadoEn: serverTimestamp() });
    }
    resetearFormProveedor();
  } catch (error) {
    console.error(error);
    errorNuevoProveedor.textContent = "No se pudo guardar el proveedor. Probá de nuevo.";
    errorNuevoProveedor.hidden = false;
  } finally {
    deshabilitarForm(formNuevoProveedor, false);
  }
});

// =====================================================================
// Compras (una compra puede traer varios elementos)
// =====================================================================

const tablaComprasBody = document.getElementById("tabla-compras-body");
const modalCompra = document.getElementById("modal-compra");
const errorCompra = document.getElementById("error-compra");
const inputCompraFecha = document.getElementById("compra-fecha");
const selectTipoFactura = document.getElementById("compra-tipo-factura");
const lineasCompraContenedor = document.getElementById("compra-lineas");
const btnAgregarLineaCompra = document.getElementById("btn-agregar-linea-compra");
const netoCalculadoEl = document.getElementById("compra-neto-calculado");
const ivaCalculadoEl = document.getElementById("compra-iva-calculado");
const totalCalculadoEl = document.getElementById("compra-total-calculado");
const tituloModalCompra = document.getElementById("titulo-modal-compra");
const btnGuardarCompra = document.getElementById("btn-guardar-compra");

let editandoCompraId = null; // id de la compra original, o null si es alta
let itemsOriginalesEdicion = []; // items de la compra tal cual estaba antes de editar

// Un <input type="date"> trabaja con "YYYY-MM-DD" en horario UTC-neutral;
// convertirlo con `new Date("YYYY-MM-DD")` interpreta esa fecha en UTC y
// puede mostrar el día anterior en Argentina (UTC-3). Por eso se arma la
// fecha a mano con los componentes locales.
function fechaInputADate(valorInput) {
  const [anio, mes, dia] = valorInput.split("-").map(Number);
  return new Date(anio, mes - 1, dia);
}
function dateAFechaInput(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ---- Resumen "Neto / IVA / Total" a partir de un total ya conocido ----
// (a diferencia de calcularDesglose de otras pantallas, acá el total ya
// viene calculado por línea — cantidad * monto, o el monto directo si es
// "precio total" — así que no hace falta cantidad*precioUnitario de nuevo)
function desgloseDesdeTotal(totalIngresado, tipoFactura) {
  if (tipoFactura === "sin_factura") {
    return { totalNeto: totalIngresado, ivaTotal: 0, totalConIva: totalIngresado };
  }
  if (tipoFactura === "con_iva_incluido") {
    const totalNeto = totalIngresado / (1 + TASA_IVA);
    const ivaTotal = totalIngresado - totalNeto;
    return { totalNeto, ivaTotal, totalConIva: totalIngresado };
  }
  // con_iva_no_incluido
  const ivaTotal = totalIngresado * TASA_IVA;
  return { totalNeto: totalIngresado, ivaTotal, totalConIva: totalIngresado + ivaTotal };
}

function crearLineaCompra(item = {}) {
  const fila = document.createElement("div");
  fila.className = "linea-compra";
  fila.innerHTML = `
    <select class="linea-elemento">${opcionesElementos()}</select>
    <input type="number" class="linea-cantidad" min="0.0001" step="any" placeholder="Cantidad" value="${item.cantidad ?? ""}" />
    <select class="linea-modo-precio">
      <option value="unitario">Precio unitario</option>
      <option value="total">Precio total</option>
    </select>
    <input type="number" class="linea-monto" min="0" step="any" placeholder="Monto" value="${item.monto ?? ""}" />
    <button type="button" class="boton-quitar-fila" title="Quitar">×</button>
  `;
  if (item.notaFactura) {
    const nota = document.createElement("div");
    nota.className = "linea-compra-nota" + (item.materiaId ? "" : " falta-elemento");
    nota.textContent = item.notaFactura;
    fila.appendChild(nota);
    fila.querySelector(".linea-elemento").addEventListener("change", () => nota.classList.remove("falta-elemento"));
  }
  if (item.materiaId && materialesCache.some((m) => m.id === item.materiaId)) {
    fila.querySelector(".linea-elemento").value = item.materiaId;
  }
  if (item.modoPrecio) fila.querySelector(".linea-modo-precio").value = item.modoPrecio;

  fila.querySelector(".boton-quitar-fila").addEventListener("click", () => {
    fila.remove();
    actualizarDesgloseCalculado();
  });
  fila.querySelectorAll("input, select").forEach((el) => el.addEventListener("input", actualizarDesgloseCalculado));
  fila.querySelectorAll("select").forEach((el) => el.addEventListener("change", actualizarDesgloseCalculado));

  return fila;
}

btnAgregarLineaCompra.addEventListener("click", () => {
  lineasCompraContenedor.appendChild(crearLineaCompra());
});

// Lee todas las líneas del formulario y devuelve un array de items
// validados, o null si falta algo (y muestra el error correspondiente).
function leerLineasCompra() {
  const filas = Array.from(lineasCompraContenedor.querySelectorAll(".linea-compra"));
  if (filas.length === 0) {
    errorCompra.textContent = "Agregá al menos un elemento a la compra.";
    errorCompra.hidden = false;
    return null;
  }
  const items = [];
  for (const fila of filas) {
    const materiaId = fila.querySelector(".linea-elemento").value;
    const cantidad = parseFloat(fila.querySelector(".linea-cantidad").value);
    const modoPrecio = fila.querySelector(".linea-modo-precio").value;
    const monto = parseFloat(fila.querySelector(".linea-monto").value);
    if (!materiaId || !(cantidad > 0) || !(monto >= 0)) {
      errorCompra.textContent = "Completá elemento, cantidad y monto en cada línea (o quitá la línea).";
      errorCompra.hidden = false;
      return null;
    }
    const montoTotalLinea = modoPrecio === "total" ? monto : cantidad * monto;
    items.push({ materiaId, cantidad, modoPrecio, monto, montoTotalLinea });
  }
  return items;
}

function actualizarDesgloseCalculado() {
  errorCompra.hidden = true;
  const filas = Array.from(lineasCompraContenedor.querySelectorAll(".linea-compra"));
  let totalNeto = 0;
  let ivaTotal = 0;
  let totalConIva = 0;

  filas.forEach((fila) => {
    const cantidad = parseFloat(fila.querySelector(".linea-cantidad").value) || 0;
    const modoPrecio = fila.querySelector(".linea-modo-precio").value;
    const monto = parseFloat(fila.querySelector(".linea-monto").value) || 0;
    const montoTotalLinea = modoPrecio === "total" ? monto : cantidad * monto;
    const d = desgloseDesdeTotal(montoTotalLinea, selectTipoFactura.value);
    totalNeto += d.totalNeto;
    ivaTotal += d.ivaTotal;
    totalConIva += d.totalConIva;
  });

  netoCalculadoEl.textContent = formatoMoneda.format(totalNeto);
  ivaCalculadoEl.textContent = formatoMoneda.format(ivaTotal);
  totalCalculadoEl.textContent = formatoMoneda.format(totalConIva);
}
selectTipoFactura.addEventListener("change", actualizarDesgloseCalculado);

function resetearFormCompra() {
  editandoCompraId = null;
  itemsOriginalesEdicion = [];
  proveedorPendiente = null;
  renderSelectCompraProveedor(proveedoresCache);
  cajaFacturaIA.hidden = false;
  mostrarEstadoIA("");
  inputCompraFecha.value = dateAFechaInput(new Date());
  selectCompraProveedor.value = "";
  selectTipoFactura.value = "con_iva_no_incluido";
  lineasCompraContenedor.innerHTML = "";
  lineasCompraContenedor.appendChild(crearLineaCompra());
  errorCompra.hidden = true;
  tituloModalCompra.textContent = "Registrar compra";
  btnGuardarCompra.textContent = "Registrar compra";
  actualizarDesgloseCalculado();
}

document.getElementById("btn-abrir-compra").addEventListener("click", () => {
  if (materialesCache.length === 0) {
    alert("Primero tenés que cargar al menos un elemento.");
    return;
  }
  resetearFormCompra();
  abrirModal(modalCompra);
});

// ---- Resumen de elementos comprados, para la tabla y las alertas ----
function resumenItemsCompra(items) {
  return items.map((it) => `${nombreMaterial(it.materiaId)} (${formatoNumero.format(it.cantidad)})`).join(", ");
}

const inputBuscadorCompras = document.getElementById("compras-buscador");
inputBuscadorCompras.addEventListener("input", renderTablaCompras);

function renderTablaCompras() {
  const texto = inputBuscadorCompras.value.trim().toLowerCase();
  const compras = texto
    ? comprasCache.filter((c) => {
        const bolsa = `${resumenItemsCompra(c.items || [])} ${nombreProveedor(c.proveedorId)}`.toLowerCase();
        return bolsa.includes(texto);
      })
    : comprasCache;

  if (compras.length === 0) {
    tablaComprasBody.innerHTML = `<tr><td colspan="6" class="fila-vacia">${
      texto ? "No hay compras que coincidan con la búsqueda." : "Todavía no hay compras registradas."
    }</td></tr>`;
    return;
  }
  tablaComprasBody.innerHTML = compras
    .map((c) => {
      const fecha = c.fecha ? formatoFecha.format(c.fecha.toDate()) : "—";
      const resumen = resumenItemsCompra(c.items || []);
      return `
      <tr>
        <td>${fecha}</td>
        <td><span class="receta-resumen" title="${escapeHtml(resumen)}">${escapeHtml(resumen)}</span></td>
        <td>${escapeHtml(nombreProveedor(c.proveedorId))}</td>
        <td class="col-numero">${formatoMoneda.format(c.precioTotalConIva)}</td>
        <td class="col-numero">${formatoMoneda.format(c.ivaTotal)}</td>
        <td class="col-acciones">
          <button type="button" class="boton-accion-fila" data-editar-compra="${c.id}">Editar</button>
          <button type="button" class="boton-accion-fila peligro" data-eliminar-compra="${c.id}">Eliminar</button>
        </td>
      </tr>`;
    })
    .join("");
}

onSnapshot(query(movimientosCompraRef, orderBy("fecha", "desc"), limit(10)), (snapshot) => {
  comprasCache = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
  renderTablaCompras();
});

tablaComprasBody.addEventListener("click", (e) => {
  const idEditar = e.target.dataset.editarCompra;
  const idEliminar = e.target.dataset.eliminarCompra;

  if (idEditar) {
    const compra = comprasCache.find((c) => c.id === idEditar);
    if (!compra) return;
    editandoCompraId = compra.id;
    itemsOriginalesEdicion = compra.items || [];
    proveedorPendiente = null;
    renderSelectCompraProveedor(proveedoresCache);
    cajaFacturaIA.hidden = true;
    mostrarEstadoIA("");
    inputCompraFecha.value = compra.fecha ? dateAFechaInput(compra.fecha.toDate()) : dateAFechaInput(new Date());
    selectCompraProveedor.value = compra.proveedorId;
    selectTipoFactura.value = compra.tipoFactura || "con_iva_no_incluido";
    lineasCompraContenedor.innerHTML = "";
    itemsOriginalesEdicion.forEach((it) => lineasCompraContenedor.appendChild(crearLineaCompra(it)));
    errorCompra.hidden = true;
    tituloModalCompra.textContent = "Editar compra";
    btnGuardarCompra.textContent = "Guardar cambios";
    actualizarDesgloseCalculado();
    abrirModal(modalCompra);
  }

  if (idEliminar) {
    const compra = comprasCache.find((c) => c.id === idEliminar);
    if (!compra) return;
    if (!confirm(`¿Eliminar esta compra (${resumenItemsCompra(compra.items || [])})? Se descuenta del stock.`))
      return;
    eliminarCompra(compra).catch((error) => {
      if (error.code === "STOCK_NEGATIVO") {
        alert(
          `No se puede eliminar: el stock de "${nombreMaterial(
            error.materiaId
          )}" ya se usó (quedaría en negativo). Revisá las producciones o compras posteriores primero.`
        );
      } else {
        console.error(error);
        alert("No se pudo eliminar la compra. Probá de nuevo.");
      }
    });
  }
});

btnGuardarCompra.addEventListener("click", async () => {
  errorCompra.hidden = true;

  const fechaValor = inputCompraFecha.value;
  let proveedorId = selectCompraProveedor.value;
  const tipoFactura = selectTipoFactura.value;
  if (!fechaValor) {
    errorCompra.textContent = "Elegí una fecha.";
    errorCompra.hidden = false;
    return;
  }
  if (!proveedorId) {
    errorCompra.textContent = "Elegí un proveedor.";
    errorCompra.hidden = false;
    return;
  }

  const items = leerLineasCompra();
  if (!items) return;

  const fecha = fechaInputADate(fechaValor);

  btnGuardarCompra.disabled = true;
  try {
    if (proveedorId === VALOR_PROVEEDOR_NUEVO) {
      proveedorId = await crearProveedorPendiente();
    }
    if (editandoCompraId) {
      await actualizarCompra(editandoCompraId, itemsOriginalesEdicion, { fecha, proveedorId, tipoFactura, items });
    } else {
      await registrarCompra({ fecha, proveedorId, tipoFactura, items });
    }
    cerrarModal(modalCompra);
  } catch (error) {
    if (error.code === "STOCK_NEGATIVO") {
      errorCompra.textContent = `Ese cambio dejaría el stock de "${nombreMaterial(
        error.materiaId
      )}" en negativo (ya se usó en otra producción o movimiento). Ajustá primero eso.`;
    } else {
      console.error(error);
      errorCompra.textContent = "No se pudo guardar la compra. Probá de nuevo.";
    }
    errorCompra.hidden = false;
  } finally {
    btnGuardarCompra.disabled = false;
  }
});

// Suma cantidades por elemento (si el mismo elemento aparece en más de
// una línea de la misma compra) para poder hacer una sola lectura/
// escritura de stock por elemento dentro de la transacción.
function agruparCantidadesPorElemento(items) {
  const mapa = {};
  items.forEach((it) => {
    mapa[it.materiaId] = (mapa[it.materiaId] || 0) + it.cantidad;
  });
  return mapa;
}

function calcularTotalesCompra(items, tipoFactura) {
  let totalNeto = 0;
  let ivaTotal = 0;
  let totalConIva = 0;
  items.forEach((it) => {
    const d = desgloseDesdeTotal(it.montoTotalLinea, tipoFactura);
    totalNeto += d.totalNeto;
    ivaTotal += d.ivaTotal;
    totalConIva += d.totalConIva;
  });
  return {
    precioTotalNeto: round2(totalNeto),
    ivaTotal: round2(ivaTotal),
    precioTotalConIva: round2(totalConIva)
  };
}

// Costo neto por unidad de cada elemento, agregando (promedio ponderado)
// si el mismo elemento aparece en más de una línea de esta compra. Se
// usa solo al REGISTRAR una compra nueva — editar o borrar una compra
// vieja no reprocesa este costo, así que siempre refleja el precio de
// la última compra cargada, no un histórico.
function calcularCostoNetoPorElemento(items, tipoFactura) {
  const acumulado = {}; // materiaId -> { totalNeto, cantidad }
  items.forEach((it) => {
    const { totalNeto } = desgloseDesdeTotal(it.montoTotalLinea, tipoFactura);
    if (!acumulado[it.materiaId]) acumulado[it.materiaId] = { totalNeto: 0, cantidad: 0 };
    acumulado[it.materiaId].totalNeto += totalNeto;
    acumulado[it.materiaId].cantidad += it.cantidad;
  });
  const costoPorElemento = {};
  Object.entries(acumulado).forEach(([materiaId, { totalNeto, cantidad }]) => {
    costoPorElemento[materiaId] = cantidad > 0 ? totalNeto / cantidad : 0;
  });
  return costoPorElemento;
}

async function registrarCompra({ fecha, proveedorId, tipoFactura, items }) {
  const cantidadesPorElemento = agruparCantidadesPorElemento(items);
  const totales = calcularTotalesCompra(items, tipoFactura);
  const costoNetoPorElemento = calcularCostoNetoPorElemento(items, tipoFactura);

  await runTransaction(db, async (tx) => {
    const lecturas = [];
    for (const materiaId of Object.keys(cantidadesPorElemento)) {
      const ref = doc(materiasPrimasRef, materiaId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("Un elemento de la compra ya no existe.");
      lecturas.push({ ref, materiaId, stockActual: snap.data().stockActual || 0 });
    }

    lecturas.forEach(({ ref, materiaId, stockActual }) => {
      tx.update(ref, {
        stockActual: stockActual + cantidadesPorElemento[materiaId],
        ultimoCostoNeto: round2(costoNetoPorElemento[materiaId]),
        ultimoCostoFecha: fecha,
        actualizadoEn: serverTimestamp()
      });
    });

    tx.set(doc(movimientosCompraRef), {
      proveedorId,
      tipoFactura,
      tieneFactura: tipoFactura !== "sin_factura",
      items: items.map((it) => ({
        materiaId: it.materiaId,
        cantidad: it.cantidad,
        modoPrecio: it.modoPrecio,
        monto: it.monto
      })),
      ...totales,
      fecha
    });
  });
}

async function actualizarCompra(compraId, itemsOriginales, { fecha, proveedorId, tipoFactura, items }) {
  const compraRef = doc(movimientosCompraRef, compraId);
  const totales = calcularTotalesCompra(items, tipoFactura);

  const cantidadesViejas = agruparCantidadesPorElemento(itemsOriginales);
  const cantidadesNuevas = agruparCantidadesPorElemento(items);
  const idsAfectados = new Set([...Object.keys(cantidadesViejas), ...Object.keys(cantidadesNuevas)]);

  await runTransaction(db, async (tx) => {
    const lecturas = [];
    for (const materiaId of idsAfectados) {
      const ref = doc(materiasPrimasRef, materiaId);
      const snap = await tx.get(ref);
      if (!snap.exists()) continue; // el elemento pudo haberse eliminado; se ignora su ajuste
      const stockActual = snap.data().stockActual || 0;
      const delta = (cantidadesNuevas[materiaId] || 0) - (cantidadesViejas[materiaId] || 0);
      const nuevoStock = stockActual - delta;
      if (nuevoStock < 0) {
        const err = new Error("Stock negativo");
        err.code = "STOCK_NEGATIVO";
        err.materiaId = materiaId;
        throw err;
      }
      lecturas.push({ ref, nuevoStock });
    }

    lecturas.forEach(({ ref, nuevoStock }) => {
      tx.update(ref, { stockActual: nuevoStock, actualizadoEn: serverTimestamp() });
    });

    tx.update(compraRef, {
      proveedorId,
      tipoFactura,
      tieneFactura: tipoFactura !== "sin_factura",
      items: items.map((it) => ({
        materiaId: it.materiaId,
        cantidad: it.cantidad,
        modoPrecio: it.modoPrecio,
        monto: it.monto
      })),
      ...totales,
      fecha,
      actualizadoEn: serverTimestamp()
    });
  });
}

async function eliminarCompra(compra) {
  const compraRef = doc(movimientosCompraRef, compra.id);
  const cantidadesPorElemento = agruparCantidadesPorElemento(compra.items || []);

  await runTransaction(db, async (tx) => {
    const lecturas = [];
    for (const materiaId of Object.keys(cantidadesPorElemento)) {
      const ref = doc(materiasPrimasRef, materiaId);
      const snap = await tx.get(ref);
      if (!snap.exists()) continue;
      const stockActual = snap.data().stockActual || 0;
      const nuevoStock = stockActual - cantidadesPorElemento[materiaId];
      if (nuevoStock < 0) {
        const err = new Error("Stock negativo");
        err.code = "STOCK_NEGATIVO";
        err.materiaId = materiaId;
        throw err;
      }
      lecturas.push({ ref, nuevoStock });
    }
    lecturas.forEach(({ ref, nuevoStock }) => {
      tx.update(ref, { stockActual: nuevoStock, actualizadoEn: serverTimestamp() });
    });
    tx.delete(compraRef);
  });
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// =====================================================================
// Helpers de modal
// =====================================================================

function abrirModal(modal) {
  modal.hidden = false;
}
function cerrarModal(modal) {
  modal.hidden = true;
}
document.querySelectorAll("[data-cerrar-modal]").forEach((btn) => {
  btn.addEventListener("click", () => {
    cerrarModal(document.getElementById(btn.dataset.cerrarModal));
  });
});

function deshabilitarForm(form, disabled) {
  form.querySelectorAll("input, select, button").forEach((el) => (el.disabled = disabled));
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// =====================================================================
// Carga de compra desde una factura (foto o PDF) leída por Claude
// =====================================================================

const cajaFacturaIA = document.getElementById("compra-caja-ia");
const inputArchivoFactura = document.getElementById("compra-archivo-factura");
const btnSubirFactura = document.getElementById("btn-subir-factura");
const estadoIA = document.getElementById("compra-estado-ia");

function mostrarEstadoIA(html, tipo = "info") {
  estadoIA.innerHTML = html;
  estadoIA.className = `estado-factura-ia ${tipo}`;
  estadoIA.hidden = !html;
}

function normalizarTexto(t) {
  return (t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(s\.?\s?a\.?\s?s?|s\.?\s?r\.?\s?l|s\.?\s?a)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}
function soloDigitos(t) {
  return (t || "").replace(/\D/g, "");
}

// Busca el proveedor de la factura entre los cargados: primero lo que
// propuso Claude, después por CUIT y por último por nombre.
function buscarProveedorExistente(p) {
  if (p.proveedor_id_existente && proveedoresCache.some((x) => x.id === p.proveedor_id_existente)) {
    return p.proveedor_id_existente;
  }
  const cuit = soloDigitos(p.cuit);
  if (cuit.length === 11) {
    const porCuit = proveedoresCache.find((x) => soloDigitos(x.cuit) === cuit);
    if (porCuit) return porCuit.id;
  }
  const nombre = normalizarTexto(p.nombre);
  if (nombre) {
    const porNombre = proveedoresCache.find((x) => normalizarTexto(x.nombre) === nombre);
    if (porNombre) return porNombre.id;
  }
  return null;
}

async function crearProveedorPendiente() {
  const { nombre, cuit } = proveedorPendiente;
  const ref = await addDoc(proveedoresRef, {
    nombre,
    cuit: cuit || null,
    activo: true,
    origen: "factura_ia",
    creadoEn: serverTimestamp()
  });
  // Desde acá el proveedor ya existe: si la compra fallara, un
  // reintento usa este mismo (no se duplica).
  proveedorPendiente = null;
  renderSelectCompraProveedor(proveedoresCache);
  if (!proveedoresCache.some((p) => p.id === ref.id)) {
    selectCompraProveedor.insertAdjacentHTML("beforeend", `<option value="${ref.id}">${escapeHtml(nombre)}</option>`);
  }
  selectCompraProveedor.value = ref.id;
  return ref.id;
}

const ETIQUETA_COMPROBANTE = {
  A: "Factura A",
  B: "Factura B",
  C: "Factura C",
  M: "Factura M",
  ticket: "Ticket",
  remito: "Remito",
  presupuesto: "Presupuesto",
  otro: "Comprobante"
};

function aplicarLecturaFactura(r) {
  if (!r.es_factura_de_compra) {
    mostrarEstadoIA(
      `<strong>No parece una factura de compra.</strong> ${escapeHtml(
        r.motivo_si_no_es || "Revisá el archivo."
      )} No se completó nada.`,
      "error"
    );
    return;
  }

  const avisos = [];

  // Fecha
  if (r.fecha && /^\d{4}-\d{2}-\d{2}$/.test(r.fecha)) {
    inputCompraFecha.value = r.fecha;
  } else {
    avisos.push("No se pudo leer la fecha: quedó la de hoy, revisala.");
  }

  // Proveedor
  const prov = r.proveedor || {};
  const idExistente = buscarProveedorExistente(prov);
  if (idExistente) {
    proveedorPendiente = null;
    renderSelectCompraProveedor(proveedoresCache);
    selectCompraProveedor.value = idExistente;
  } else if (prov.nombre) {
    proveedorPendiente = { nombre: prov.nombre.trim(), cuit: prov.cuit || null };
    renderSelectCompraProveedor(proveedoresCache);
    selectCompraProveedor.value = VALOR_PROVEEDOR_NUEVO;
    avisos.push(
      `El proveedor <strong>${escapeHtml(prov.nombre)}</strong>${
        prov.cuit ? ` (CUIT ${escapeHtml(prov.cuit)})` : ""
      } no estaba cargado: se va a crear al registrar la compra.`
    );
  } else {
    avisos.push("No se pudo leer el proveedor: elegilo a mano.");
  }

  // Tipo de comprobante → facturación de la compra.
  // Factura A/M: el IVA se discrimina → precios sin IVA (+21%).
  // B, C, ticket u otros: el IVA no se puede tomar como crédito → "sin factura" con el importe final.
  const items = Array.isArray(r.items) ? r.items : [];
  const discriminaIva = r.tipo_comprobante === "A" || r.tipo_comprobante === "M";
  const todosConNeto = items.length > 0 && items.every((it) => typeof it.importe_linea_sin_iva === "number");
  let usarNeto;
  if (discriminaIva && todosConNeto) {
    selectTipoFactura.value = "con_iva_no_incluido";
    usarNeto = true;
  } else if (discriminaIva) {
    selectTipoFactura.value = "con_iva_incluido";
    usarNeto = false;
  } else {
    selectTipoFactura.value = "sin_factura";
    usarNeto = false;
    avisos.push(
      `Es ${ETIQUETA_COMPROBANTE[r.tipo_comprobante] || "un comprobante"} (no discrimina IVA): se cargó como «Sin factura» con el importe final. Cambialo si corresponde.`
    );
  }

  // Líneas
  lineasCompraContenedor.innerHTML = "";
  let sinElemento = 0;
  items.forEach((it) => {
    const materiaId = it.elemento_id && materialesCache.some((m) => m.id === it.elemento_id) ? it.elemento_id : "";
    if (!materiaId) sinElemento++;
    const importe = usarNeto ? it.importe_linea_sin_iva : (it.importe_linea_final ?? it.importe_linea_sin_iva);
    const partesNota = [`En la factura: «${it.descripcion}»`];
    if (it.nota) partesNota.push(it.nota);
    if (!materiaId) partesNota.push("→ elegí el elemento (o quitá la línea si no va al stock)");
    lineasCompraContenedor.appendChild(
      crearLineaCompra({
        materiaId,
        cantidad: typeof it.cantidad === "number" ? Math.round(it.cantidad * 10000) / 10000 : "",
        modoPrecio: "total",
        monto: typeof importe === "number" ? round2(importe) : "",
        notaFactura: partesNota.join(" · ")
      })
    );
  });
  if (items.length === 0) {
    lineasCompraContenedor.appendChild(crearLineaCompra());
    avisos.push("No se encontraron renglones en la factura: cargalos a mano.");
  }
  if (sinElemento > 0) {
    avisos.push(
      `${sinElemento} renglón(es) no coinciden con ningún elemento cargado: elegilos en la lista (si es un elemento nuevo, crealo primero con «+ Nuevo elemento»).`
    );
  }
  actualizarDesgloseCalculado();

  // Control: el total calculado contra el total impreso en la factura.
  const totalFactura = r.total_comprobante;
  if (typeof totalFactura === "number" && totalFactura > 0) {
    const filas = Array.from(lineasCompraContenedor.querySelectorAll(".linea-compra"));
    let totalCalculado = 0;
    filas.forEach((fila) => {
      const cantidad = parseFloat(fila.querySelector(".linea-cantidad").value) || 0;
      const modo = fila.querySelector(".linea-modo-precio").value;
      const monto = parseFloat(fila.querySelector(".linea-monto").value) || 0;
      totalCalculado += desgloseDesdeTotal(modo === "total" ? monto : cantidad * monto, selectTipoFactura.value).totalConIva;
    });
    const diferencia = totalFactura - totalCalculado;
    if (Math.abs(diferencia) > Math.max(1, totalFactura * 0.005)) {
      avisos.push(
        `El total de la factura es ${formatoMoneda.format(totalFactura)} y lo cargado suma ${formatoMoneda.format(
          totalCalculado
        )} (diferencia ${formatoMoneda.format(diferencia)}). Puede deberse a percepciones u otros conceptos: revisalo.`
      );
    }
  }

  (r.observaciones || []).forEach((o) => avisos.push(escapeHtml(o)));

  const titulo = `${ETIQUETA_COMPROBANTE[r.tipo_comprobante] || "Comprobante"}${
    r.numero_comprobante ? ` ${escapeHtml(r.numero_comprobante)}` : ""
  }${prov.nombre ? ` de ${escapeHtml(prov.nombre.replace(/\.+$/, ""))}` : ""}`;
  mostrarEstadoIA(
    `<strong>✓ Leída: ${titulo}.</strong> Revisá los datos y tocá «Registrar compra». Nada se guarda hasta que lo confirmes.` +
      (avisos.length ? `<ul>${avisos.map((a) => `<li>${a}</li>`).join("")}</ul>` : ""),
    avisos.length ? "aviso" : "ok"
  );
}

inputArchivoFactura.addEventListener("change", async () => {
  const archivo = inputArchivoFactura.files[0];
  inputArchivoFactura.value = ""; // permite volver a subir el mismo archivo
  if (!archivo) return;

  if (!hayClaveIA()) {
    mostrarEstadoIA(
      "Para leer facturas falta cargar la clave de IA en el menú <strong>Datos y configuración</strong>.",
      "error"
    );
    return;
  }

  btnSubirFactura.classList.add("cargando");
  mostrarEstadoIA(`Leyendo <strong>${escapeHtml(archivo.name)}</strong> con Claude… (puede tardar unos segundos)`, "info");
  try {
    const config = obtenerConfig();
    const resultado = await leerFacturaCompra(archivo, {
      empresa: { razonSocial: config.empresaRazonSocial, cuit: config.empresaCuit },
      proveedores: proveedoresCache.map((p) => ({ id: p.id, nombre: p.nombre, cuit: p.cuit || "" })),
      elementos: materialesCache.map((m) => ({ id: m.id, nombre: m.nombre, unidad: m.unidad, detalle: detalleParaIA(m) }))
    });
    aplicarLecturaFactura(resultado);
  } catch (error) {
    console.error(error);
    mostrarEstadoIA(escapeHtml(error.message || "No se pudo leer la factura."), "error");
  } finally {
    btnSubirFactura.classList.remove("cargando");
  }
});
