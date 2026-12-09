// =====================================================================
// Buscador de ítems (productos y conjuntos) para las líneas de
// Ventas y Presupuestos.
//
// El <select> original sigue existiendo (oculto) y es la fuente de
// verdad: el resto del código sigue leyendo select.value y escuchando
// su evento "change", sin cambios. Este módulo solo le pone adelante
// un campo de texto donde se tipean las primeras letras y aparece la
// lista filtrada.
//
// Ítem de texto libre (solo si se habilita): se guarda en el select
// como una opción con valor "libre:<texto codificado>". No pertenece
// al catálogo, no tiene precio sugerido y no mueve stock.
// =====================================================================

const PREFIJO_LIBRE = "libre:";

export function valorLibre(texto) {
  return PREFIJO_LIBRE + encodeURIComponent(texto);
}

export function esValorLibre(valor) {
  return typeof valor === "string" && valor.startsWith(PREFIJO_LIBRE);
}

export function textoDeValorLibre(valor) {
  return decodeURIComponent(valor.slice(PREFIJO_LIBRE.length));
}

// Valor del select para un ítem guardado en Firestore.
export function valorDeItemGuardado(item) {
  if (item.tipo === "libre") return valorLibre(item.nombreSnapshot || "");
  return `${item.tipo}:${item.refId}`;
}

// Sin tildes ni mayúsculas, para que "modulo" encuentre "Módulo".
function normalizar(texto) {
  return (texto || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function asegurarOpcionLibre(select, valor) {
  if (!esValorLibre(valor)) return;
  const existe = Array.from(select.options).some((o) => o.value === valor);
  if (existe) return;
  const opcion = document.createElement("option");
  opcion.value = valor;
  opcion.textContent = textoDeValorLibre(valor);
  opcion.dataset.libre = "1";
  select.appendChild(opcion);
}

// Fija el ítem elegido de un select con buscador (sirve también para
// ítems de texto libre al editar un presupuesto o una venta).
export function establecerItem(select, valor) {
  asegurarOpcionLibre(select, valor);
  select.value = valor;
  if (select._sincronizarBuscador) select._sincronizarBuscador();
}

// Reemplaza las opciones del catálogo (cuando cambian productos o
// conjuntos) sin perder lo que ya estaba elegido en la línea.
export function reemplazarOpciones(select, html) {
  const valorPrevio = select.value;
  select.innerHTML = html;
  if (valorPrevio) establecerItem(select, valorPrevio);
  else if (select._sincronizarBuscador) select._sincronizarBuscador();
}

/**
 * Convierte un <select> de ítems en un buscador.
 * @param {HTMLSelectElement} select
 * @param {object} opciones
 * @param {boolean} [opciones.permitirTextoLibre] ofrece "Usar texto libre" cuando lo escrito no está en la lista
 * @param {(valor:string)=>string} [opciones.detalle] texto chico a la derecha de cada opción (ej. stock)
 */
export function crearBuscadorItems(select, { permitirTextoLibre = false, detalle = null } = {}) {
  const contenedor = document.createElement("div");
  contenedor.className = "buscador-item";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "buscador-item-input";
  input.autocomplete = "off";
  input.placeholder = permitirTextoLibre
    ? "Buscar producto o conjunto, o escribir un ítem…"
    : "Buscar producto o conjunto…";
  const lista = document.createElement("ul");
  lista.className = "buscador-item-lista";
  lista.hidden = true;

  select.parentNode.insertBefore(contenedor, select);
  contenedor.appendChild(input);
  contenedor.appendChild(lista);
  contenedor.appendChild(select);
  select.hidden = true;
  select.tabIndex = -1;

  let resultados = []; // [{valor, texto, grupo, libre}]
  let activo = -1;

  function etiquetaSeleccionada() {
    const opcion = select.selectedOptions[0];
    return opcion && opcion.value ? opcion.textContent : "";
  }

  function sincronizar() {
    input.value = etiquetaSeleccionada();
    input.classList.toggle("buscador-item-libre", esValorLibre(select.value));
  }
  select._sincronizarBuscador = sincronizar;

  function opcionesCatalogo() {
    return Array.from(select.querySelectorAll("option"))
      .filter((o) => o.value && !o.dataset.libre)
      .map((o) => ({
        valor: o.value,
        texto: o.textContent,
        grupo: o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : ""
      }));
  }

  function filtrar() {
    const consulta = normalizar(input.value.trim());
    const todas = opcionesCatalogo();
    if (!consulta) {
      resultados = todas;
    } else {
      const palabras = consulta.split(/\s+/);
      resultados = todas
        .filter((o) => {
          const t = normalizar(o.texto);
          return palabras.every((p) => t.includes(p));
        })
        // Primero los que empiezan con lo tipeado.
        .sort((a, b) => {
          const aEmpieza = normalizar(a.texto).startsWith(consulta) ? 0 : 1;
          const bEmpieza = normalizar(b.texto).startsWith(consulta) ? 0 : 1;
          return aEmpieza - bEmpieza;
        });
    }
    const textoEscrito = input.value.trim();
    const coincideExacto = resultados.some((o) => normalizar(o.texto) === consulta);
    if (permitirTextoLibre && textoEscrito && !coincideExacto) {
      resultados.push({ valor: valorLibre(textoEscrito), texto: textoEscrito, grupo: "", libre: true });
    }
    activo = resultados.length > 0 ? 0 : -1;
    dibujar();
  }

  function dibujar() {
    lista.innerHTML = "";
    if (resultados.length === 0) {
      const vacio = document.createElement("li");
      vacio.className = "buscador-item-vacio";
      vacio.textContent = "No hay coincidencias";
      lista.appendChild(vacio);
    }
    let grupoAnterior = null;
    resultados.forEach((r, i) => {
      if (!r.libre && r.grupo && r.grupo !== grupoAnterior) {
        const cab = document.createElement("li");
        cab.className = "buscador-item-grupo";
        cab.textContent = r.grupo;
        lista.appendChild(cab);
        grupoAnterior = r.grupo;
      }
      const li = document.createElement("li");
      li.className = "buscador-item-opcion" + (r.libre ? " es-libre" : "") + (i === activo ? " activa" : "");
      const nombre = document.createElement("span");
      nombre.textContent = r.libre ? `✎ Usar como ítem de texto libre: «${r.texto}»` : r.texto;
      li.appendChild(nombre);
      if (!r.libre && detalle) {
        const extra = detalle(r.valor);
        if (extra) {
          const d = document.createElement("span");
          d.className = "buscador-item-detalle";
          d.textContent = extra;
          li.appendChild(d);
        }
      }
      // mousedown (no click) para que se elija antes de que el input pierda el foco.
      li.addEventListener("mousedown", (e) => {
        e.preventDefault();
        elegir(i);
      });
      lista.appendChild(li);
    });
    lista.hidden = false;
    const activa = lista.querySelector(".activa");
    if (activa) activa.scrollIntoView({ block: "nearest" });
  }

  function cerrar() {
    lista.hidden = true;
  }

  function elegir(indice) {
    const r = resultados[indice];
    if (!r) return;
    const cambio = select.value !== r.valor;
    establecerItem(select, r.valor);
    cerrar();
    if (cambio) select.dispatchEvent(new Event("change"));
  }

  input.addEventListener("focus", () => {
    input.select();
    filtrar();
  });
  input.addEventListener("input", filtrar);
  input.addEventListener("keydown", (e) => {
    if (lista.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      filtrar();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (resultados.length) activo = (activo + 1) % resultados.length;
      dibujar();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (resultados.length) activo = (activo - 1 + resultados.length) % resultados.length;
      dibujar();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activo >= 0) elegir(activo);
    } else if (e.key === "Escape") {
      e.preventDefault();
      sincronizar();
      cerrar();
    }
  });
  // Si se sale sin elegir nada, vuelve a mostrar lo que estaba elegido
  // (lo escrito a medias no se guarda por error).
  input.addEventListener("blur", () => {
    sincronizar();
    cerrar();
  });

  sincronizar();
  return { input, sincronizar };
}
