// =====================================================================
// Utilidades para elementos (materia prima). Las chapas guardan sus
// medidas para que el sistema (y Claude, al leer facturas o armar
// recetas) sepa el tamaño real de cada chapa:
//   { tipo: "chapa", chapa: { ladoA: 1, ladoB: 2, calibre: "22" } }
// ladoA y ladoB en metros; el calibre es el número de chapa (espesor).
// =====================================================================

const formatoMedida = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 });

export function esChapa(elemento) {
  return !!(elemento && elemento.tipo === "chapa" && elemento.chapa);
}

export function areaChapa(elemento) {
  if (!esChapa(elemento)) return null;
  const { ladoA, ladoB } = elemento.chapa;
  return ladoA > 0 && ladoB > 0 ? ladoA * ladoB : null;
}

export function formatoMetros(valor) {
  return formatoMedida.format(valor);
}

// Texto corto para mostrar en tablas: "1 × 2 m · calibre #22"
export function resumenChapa(elemento) {
  if (!esChapa(elemento)) return "";
  const { ladoA, ladoB, calibre } = elemento.chapa;
  return `${formatoMetros(ladoA)} × ${formatoMetros(ladoB)} m · calibre #${calibre}`;
}

// Texto para pasarle a Claude junto con la lista de elementos.
export function detalleParaIA(elemento) {
  if (!esChapa(elemento)) return "";
  const { ladoA, ladoB, calibre } = elemento.chapa;
  const area = areaChapa(elemento);
  return `CHAPA de ${formatoMetros(ladoA)} m × ${formatoMetros(ladoB)} m (${formatoMetros(area)} m² por chapa), calibre #${calibre}`;
}

// Nombre sugerido a partir de las medidas: "Chapa #22 1x2 m"
export function nombreSugeridoChapa(ladoA, ladoB, calibre) {
  if (!(ladoA > 0) || !(ladoB > 0) || !calibre) return "";
  return `Chapa #${calibre} ${formatoMetros(ladoA)}x${formatoMetros(ladoB)} m`;
}

// Intenta deducir las medidas del nombre de un elemento existente
// ("Chapa #22 1x2m" → A 1, B 2, calibre 22) para no tener que tipearlas.
export function medidasDesdeNombre(nombre) {
  const texto = nombre || "";
  const calibre = (texto.match(/#\s*(\d{1,2})/) || [])[1] || "";
  const m = texto.match(/(\d+(?:[.,]\d+)?)\s*[xX×]\s*(\d+(?:[.,]\d+)?)/);
  const num = (s) => parseFloat(String(s).replace(",", "."));
  return {
    ladoA: m ? num(m[1]) : null,
    ladoB: m ? num(m[2]) : null,
    calibre
  };
}
