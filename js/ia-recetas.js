// =====================================================================
// Asistente de recetas con Claude: a partir de una explicación en
// lenguaje común ("de una chapa de 1x2 salen 6 estantes", "un tarro de
// 20 L de pintura alcanza para 500 estantes") calcula el consumo por
// unidad de producto de cada elemento, en la unidad de ese elemento.
// =====================================================================

import { pedirConHerramienta } from "./ia-claude.js";

const HERRAMIENTA_RECETA = {
  name: "proponer_receta",
  description: "Devuelve la receta calculada (consumo por UNA unidad de producto) o las preguntas que faltan para calcularla.",
  input_schema: {
    type: "object",
    properties: {
      estado: {
        type: "string",
        enum: ["receta", "preguntas"],
        description: "«preguntas» solo si falta un dato imprescindible para calcular algún consumo; si no, «receta»."
      },
      preguntas: {
        type: "array",
        items: { type: "string" },
        description: "Máximo 3 preguntas concretas y cortas, en lenguaje simple (sin tecnicismos)."
      },
      renglones: {
        type: "array",
        items: {
          type: "object",
          properties: {
            elemento_id: { type: ["string", "null"], description: "id del elemento de la lista, o null si el material mencionado no está cargado." },
            elemento_nombre: { type: "string", description: "Nombre del elemento de la lista, o el nombre sugerido si no existe." },
            cantidad_por_unidad: { type: "number", description: "Consumo para fabricar UNA unidad del producto, en la unidad del elemento." },
            unidad: { type: "string" },
            calculo: { type: "string", description: "La cuenta en una línea, ej: «1 chapa de 2 m² ÷ 6 estantes = 0,3333 m²»." }
          },
          required: ["elemento_id", "elemento_nombre", "cantidad_por_unidad", "unidad", "calculo"]
        }
      },
      supuestos: {
        type: "array",
        items: { type: "string" },
        description: "Supuestos que hiciste y que conviene confirmar."
      },
      resumen: { type: "string", description: "Una o dos oraciones explicando la receta para alguien sin conocimientos técnicos." }
    },
    required: ["estado", "preguntas", "renglones", "supuestos", "resumen"]
  }
};

function instrucciones({ producto, elementos, recetaActual, recetasReferencia, conversacion }) {
  const fmtReceta = (receta) =>
    receta.map((r) => `${r.nombre}: ${r.cantidad} ${r.unidad || ""}`.trim()).join("; ");
  return `Sos un ingeniero de producción de una fábrica de estanterías metálicas en Argentina (chapa plegada, parantes, estantes, góndolas, pintura en polvo al horno, tornillería).
Tu tarea: armar la RECETA del producto «${producto}», es decir, cuánto de cada elemento se consume para fabricar UNA unidad.
Quien te escribe NO es técnico: explica en sus palabras rendimientos prácticos (cuántas piezas salen de una chapa, para cuántas piezas alcanza un tarro, etc.).

Reglas de cálculo:
- Usá SIEMPRE la unidad del elemento de la lista. Convertí lo que diga la persona a esa unidad (ej.: si la chapa se mide en m² y de una chapa de 1x2 m salen 6 estantes → 2 m² ÷ 6 = 0,3333 m² por estante; si se mide por unidad de chapa → 1 ÷ 6 = 0,1667).
- Chapas: las que figuran como CHAPA tienen sus medidas reales. Si se miden por «unidad», el consumo es en chapas enteras: piezas por chapa = N → consumo = 1 ÷ N chapa. Si la persona da la medida de la pieza (desarrollo) en vez del rendimiento, podés calcular cuántas piezas entran en la chapa con sus medidas A × B solo si el acomodo es claro (cortes rectos, sin dudas); mostrá la cuenta en «calculo» y anotalo en «supuestos» para que lo confirme. Si hay dudas sobre el acomodo, preguntá cuántas salen por chapa.
- Los rendimientos que da la persona ya incluyen el recorte/desperdicio normal: NO agregues porcentajes de desperdicio extra salvo que te los pida. Las pérdidas reales las mide el sistema aparte (producción teórica vs. real).
- Si para convertir hace falta un dato que no te dieron y no se puede deducir con seguridad (ej.: litros → kg de pintura, medida de la chapa, cuántos tornillos lleva), pedilo en «preguntas» (estado = «preguntas»). No inventes datos. Si el dato es estándar y seguro (ej.: una chapa de 1x2 m tiene 2 m²), usalo y anotalo en «calculo».
- Si la persona menciona un material que no está en la lista, devolvelo con elemento_id = null y el nombre sugerido.
- Elegí el elemento correcto de la lista según el texto (calibre #, medidas, tipo). Si hay ambigüedad entre dos elementos, preguntá.
- Redondeá cantidad_por_unidad a 4 decimales significativos como máximo.
- Escribí todo en español rioplatense simple.

Elementos cargados (id | nombre | unidad | medidas si es chapa):
${elementos.map((e) => `${e.id} | ${e.nombre} | ${e.unidad || "-"}${e.detalle ? ` | ${e.detalle}` : ""}`).join("\n") || "(ninguno)"}

${recetaActual.length ? `Receta actual de este producto (puede estar incompleta o mal): ${fmtReceta(recetaActual)}\n` : ""}${
    recetasReferencia.length
      ? `Recetas de otros productos ya cargadas (solo como referencia de criterio):\n${recetasReferencia
          .map((r) => `- ${r.producto}: ${fmtReceta(r.receta)}`)
          .join("\n")}\n`
      : ""
  }
Conversación con la persona:
${conversacion.map((t) => `${t.rol === "persona" ? "PERSONA" : "VOS (preguntaste)"}: ${t.texto}`).join("\n")}`;
}

export async function proponerReceta(datos) {
  return pedirConHerramienta([{ type: "text", text: instrucciones(datos) }], HERRAMIENTA_RECETA, { maxTokens: 4000 });
}
