// =====================================================================
// Conexión con la API de Claude (Anthropic) directamente desde el
// navegador — la app no tiene servidor propio. La clave se lee de la
// configuración (panel "Datos y configuración").
// =====================================================================

import { obtenerConfig, MODELO_IA_POR_DEFECTO } from "./config-app.js";

const URL_API = "https://api.anthropic.com/v1/messages";

export class ErrorIA extends Error {
  constructor(mensaje, codigo) {
    super(mensaje);
    this.codigo = codigo;
  }
}

export function hayClaveIA() {
  return !!(obtenerConfig().anthropicApiKey || "").trim();
}

async function llamarClaude(cuerpo, { apiKey, modelo } = {}) {
  const config = obtenerConfig();
  const clave = (apiKey ?? config.anthropicApiKey ?? "").trim();
  if (!clave) {
    throw new ErrorIA(
      "Todavía no hay una clave de IA cargada. Cargala en el menú «Datos y configuración».",
      "SIN_CLAVE"
    );
  }

  let respuesta;
  try {
    respuesta = await fetch(URL_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": clave,
        "anthropic-version": "2023-06-01",
        // Necesario para llamar a la API desde una página web.
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({ model: modelo || config.modeloIA || MODELO_IA_POR_DEFECTO, ...cuerpo })
    });
  } catch (e) {
    throw new ErrorIA("No se pudo conectar con Claude. Revisá la conexión a internet y probá de nuevo.", "RED");
  }

  let datos = null;
  try {
    datos = await respuesta.json();
  } catch (e) {
    /* respuesta sin JSON */
  }

  if (!respuesta.ok) {
    const detalle = datos?.error?.message || `HTTP ${respuesta.status}`;
    const s = respuesta.status;
    if (s === 401) throw new ErrorIA("La clave de IA no es válida. Revisala en «Datos y configuración».", "CLAVE_INVALIDA");
    if (s === 403) throw new ErrorIA(`La clave no tiene permiso para esta operación (${detalle}).`, "SIN_PERMISO");
    if (s === 404) throw new ErrorIA(`El modelo elegido no está disponible para esta clave (${detalle}). Probá con otro modelo en «Datos y configuración».`, "MODELO");
    if (s === 413) throw new ErrorIA("El archivo es demasiado grande para enviarlo. Probá con una foto más liviana o un PDF más chico.", "TAMANIO");
    if (s === 429) throw new ErrorIA("Se alcanzó el límite de uso de la cuenta de Anthropic. Esperá un momento o revisá el saldo de la cuenta.", "LIMITE");
    if (s === 529 || s >= 500) throw new ErrorIA("El servicio de Claude está saturado en este momento. Probá de nuevo en unos minutos.", "SATURADO");
    if (/credit|balance/i.test(detalle)) throw new ErrorIA("La cuenta de Anthropic no tiene saldo suficiente. Cargá crédito en console.anthropic.com.", "SALDO");
    throw new ErrorIA(`Claude rechazó el pedido: ${detalle}`, "OTRO");
  }
  return datos;
}

// Pedido mínimo para verificar que la clave y el modelo funcionan.
export async function probarConexionIA({ apiKey, modelo }) {
  const datos = await llamarClaude(
    { max_tokens: 16, messages: [{ role: "user", content: "Respondé solamente: OK" }] },
    { apiKey, modelo }
  );
  return (datos.content || []).map((b) => b.text || "").join("").trim();
}

// ---------------------------------------------------------------------
// Archivos → bloques de contenido para la API
// ---------------------------------------------------------------------

const MAX_LADO_IMAGEN = 2000; // px: suficiente para leer una factura, liviano para enviar
const MAX_MB_PDF = 20;

function leerComoBase64(blob) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(String(lector.result).split(",")[1]);
    lector.onerror = () => reject(lector.error);
    lector.readAsDataURL(blob);
  });
}

async function imagenReducida(archivo) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(archivo);
  } catch (e) {
    throw new ErrorIA(
      "No se pudo abrir la imagen. Probá con una foto en JPG o PNG (en iPhone: compartir la foto como JPG) o con el PDF.",
      "FORMATO"
    );
  }
  const escala = Math.min(1, MAX_LADO_IMAGEN / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * escala);
  canvas.height = Math.round(bitmap.height * escala);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.88));
  return leerComoBase64(blob);
}

async function bloqueDeArchivo(archivo) {
  const esPdf = archivo.type === "application/pdf" || /\.pdf$/i.test(archivo.name);
  if (esPdf) {
    if (archivo.size > MAX_MB_PDF * 1024 * 1024) {
      throw new ErrorIA(`El PDF pesa más de ${MAX_MB_PDF} MB. Probá con uno más liviano.`, "TAMANIO");
    }
    return {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: await leerComoBase64(archivo) }
    };
  }
  if (archivo.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(archivo.name)) {
    return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: await imagenReducida(archivo) } };
  }
  throw new ErrorIA("Ese tipo de archivo no se puede leer. Subí una foto (JPG/PNG) o un PDF.", "FORMATO");
}

// ---------------------------------------------------------------------
// Lectura de facturas de compra
// ---------------------------------------------------------------------

const HERRAMIENTA_FACTURA = {
  name: "cargar_factura_de_compra",
  description: "Devuelve los datos de la factura de compra ya interpretados para cargarlos en el sistema.",
  input_schema: {
    type: "object",
    properties: {
      es_factura_de_compra: {
        type: "boolean",
        description: "true si el archivo es un comprobante de una compra hecha por la empresa (la empresa es el comprador/receptor)."
      },
      motivo_si_no_es: { type: ["string", "null"] },
      proveedor: {
        type: "object",
        properties: {
          proveedor_id_existente: {
            type: ["string", "null"],
            description: "id del proveedor de la lista si es el mismo (por CUIT o nombre). null si no está en la lista."
          },
          nombre: { type: "string", description: "Razón social o nombre de fantasía del emisor, tal como figura." },
          cuit: { type: ["string", "null"], description: "CUIT del emisor con formato XX-XXXXXXXX-X, o null." }
        },
        required: ["proveedor_id_existente", "nombre", "cuit"]
      },
      fecha: { type: ["string", "null"], description: "Fecha de emisión en formato YYYY-MM-DD." },
      tipo_comprobante: {
        type: "string",
        enum: ["A", "B", "C", "M", "ticket", "remito", "presupuesto", "otro"]
      },
      numero_comprobante: { type: ["string", "null"] },
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            descripcion: { type: "string", description: "Descripción del renglón tal como figura en la factura." },
            elemento_id: {
              type: ["string", "null"],
              description: "id del elemento de la lista que corresponde a este renglón, o null si ninguno corresponde con seguridad."
            },
            cantidad: {
              type: "number",
              description: "Cantidad, expresada en la unidad del elemento elegido cuando la conversión es inequívoca."
            },
            importe_linea_sin_iva: {
              type: ["number", "null"],
              description: "Importe total del renglón SIN IVA, con descuentos ya aplicados."
            },
            importe_linea_final: {
              type: ["number", "null"],
              description: "Importe total del renglón tal como lo paga el comprador (con IVA si corresponde), con descuentos aplicados."
            },
            nota: { type: ["string", "null"], description: "Aclaración breve si hubo una conversión de unidades o una duda." }
          },
          required: ["descripcion", "elemento_id", "cantidad", "importe_linea_sin_iva", "importe_linea_final", "nota"]
        }
      },
      total_sin_iva: { type: ["number", "null"] },
      iva_total: { type: ["number", "null"] },
      total_comprobante: { type: ["number", "null"] },
      observaciones: {
        type: "array",
        items: { type: "string" },
        description: "Avisos para quien carga: percepciones, alícuotas de IVA distintas de 21%, datos ilegibles, etc."
      }
    },
    required: [
      "es_factura_de_compra",
      "motivo_si_no_es",
      "proveedor",
      "fecha",
      "tipo_comprobante",
      "numero_comprobante",
      "items",
      "total_sin_iva",
      "iva_total",
      "total_comprobante",
      "observaciones"
    ]
  }
};

function instrucciones({ empresa, proveedores, elementos }) {
  return `Sos el asistente de carga de compras de una fábrica de estanterías metálicas en Argentina.
La empresa que COMPRA es: ${empresa.razonSocial || "(sin dato)"}, CUIT ${empresa.cuit || "(sin dato)"}.
Leé el comprobante adjunto y devolvé los datos con la herramienta cargar_factura_de_compra.

Reglas:
- El proveedor es el EMISOR del comprobante (nunca la empresa compradora). Si la empresa compradora figura como emisor, no es una compra: es_factura_de_compra = false.
- proveedor_id_existente: usá el id de la lista de proveedores solo si es claramente el mismo (mismo CUIT, o mismo nombre). Si no, null.
- elemento_id: elegí de la lista de elementos el que corresponde a cada renglón. Si no estás seguro, null (la persona lo elige después). No fuerces coincidencias.
- cantidad: si el renglón corresponde a un elemento y la conversión a la unidad del elemento es inequívoca (por ejemplo 2 chapas de 1x2 m = 4 m² si el elemento se mide en m²), convertí y explicalo en "nota". Si no es inequívoca, dejá la cantidad como figura y explicalo en "nota".
- Chapas: si el elemento es una CHAPA y su unidad es «unidad», la cantidad es la cantidad de chapas enteras. Si la factura la expresa en m², convertí con la superficie de cada chapa; si la expresa en kg y no figura el peso por chapa, NO lo estimes: dejá la cantidad como figura y avisalo en "nota". Si las medidas o el calibre de la factura no coinciden con los de la chapa cargada, no la asocies (elemento_id = null).
- Importes: números sin separadores de miles (1234.56). Si hay descuentos o bonificaciones generales, repartilos proporcionalmente en los renglones para que la suma coincida con el total, y avisalo en observaciones.
- importe_linea_sin_iva: completalo siempre que la factura discrimine IVA (tipo A o M). importe_linea_final: completalo siempre.
- Percepciones (IIBB, IVA, ganancias), impuestos internos, fletes o recargos que no sean un elemento: NO los incluyas como renglón; mencionalos en observaciones con su importe.
- Si alguna alícuota de IVA no es 21%, avisalo en observaciones.
- Si un dato no se lee, usá null y avisalo en observaciones. No inventes datos.

Proveedores ya cargados (id | nombre | cuit):
${proveedores.map((p) => `${p.id} | ${p.nombre} | ${p.cuit || "-"}`).join("\n") || "(ninguno)"}

Elementos ya cargados (id | nombre | unidad | medidas si es chapa):
${elementos.map((e) => `${e.id} | ${e.nombre} | ${e.unidad || "-"}${e.detalle ? ` | ${e.detalle}` : ""}`).join("\n") || "(ninguno)"}`;
}

// Pedido genérico que obliga a Claude a responder con una herramienta
// (datos estructurados). `contenido` es el array de bloques del mensaje.
export async function pedirConHerramienta(contenido, herramienta, { maxTokens = 4000 } = {}) {
  const datos = await llamarClaude({
    max_tokens: maxTokens,
    tools: [herramienta],
    tool_choice: { type: "tool", name: herramienta.name },
    messages: [{ role: "user", content: contenido }]
  });
  if (datos.stop_reason === "max_tokens") {
    throw new ErrorIA("La respuesta quedó incompleta. Probá con una descripción más corta.", "LARGA");
  }
  const uso = (datos.content || []).find((b) => b.type === "tool_use");
  if (!uso || !uso.input) throw new ErrorIA("Claude no devolvió una respuesta válida. Probá de nuevo.", "SIN_DATOS");
  return uso.input;
}

export async function leerFacturaCompra(archivo, { empresa, proveedores, elementos }) {
  const bloque = await bloqueDeArchivo(archivo);
  const datos = await llamarClaude({
    max_tokens: 8000,
    tools: [HERRAMIENTA_FACTURA],
    tool_choice: { type: "tool", name: HERRAMIENTA_FACTURA.name },
    messages: [
      {
        role: "user",
        content: [bloque, { type: "text", text: instrucciones({ empresa, proveedores, elementos }) }]
      }
    ]
  });
  const uso = (datos.content || []).find((b) => b.type === "tool_use");
  if (!uso || !uso.input) {
    throw new ErrorIA("Claude no devolvió los datos de la factura. Probá de nuevo o con una foto más clara.", "SIN_DATOS");
  }
  if (datos.stop_reason === "max_tokens") {
    throw new ErrorIA("La factura es demasiado larga para leerla de una vez. Cargala a mano o dividila.", "LARGA");
  }
  return uso.input;
}
