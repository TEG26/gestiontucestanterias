// =====================================================================
// Configuración general de la app (documento único en Firestore:
// configuracion/general). La leen el panel "Datos y configuración" y
// cualquier módulo que la necesite (por ejemplo, la lectura de
// facturas con IA).
//
// Seguridad: las reglas de Firestore (firestore.rules) solo dejan leer
// y escribir a los emails autorizados, así que la clave de IA queda
// accesible únicamente para los dueños del negocio.
// =====================================================================

import { db } from "./firebase-config.js";
import {
  doc,
  onSnapshot,
  setDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

export const configRef = doc(db, "configuracion", "general");

// Modelos de Claude disponibles para leer facturas.
export const MODELOS_IA = [
  { id: "claude-sonnet-5-5", nombre: "Sonnet 5.5 — equilibrado (recomendado)" },
  { id: "claude-opus-5-5", nombre: "Opus 5.5 — más preciso, más caro" },
  { id: "claude-haiku-5-5", nombre: "Haiku 5.5 — más rápido y barato" }
];
export const MODELO_IA_POR_DEFECTO = "claude-sonnet-5-5";

// Valores iniciales tomados de los datos que ya figuran en el remito y
// el presupuesto impresos. Se pueden editar desde el panel.
const VALORES_POR_DEFECTO = {
  anthropicApiKey: "",
  modeloIA: MODELO_IA_POR_DEFECTO,
  empresaRazonSocial: "FACTORY HOLDING S.A.S",
  empresaCuit: "30-71779378-8"
};

let configActual = { ...VALORES_POR_DEFECTO };
let cargada = false;
const suscriptores = new Set();

onSnapshot(
  configRef,
  (snap) => {
    configActual = { ...VALORES_POR_DEFECTO, ...(snap.exists() ? snap.data() : {}) };
    cargada = true;
    suscriptores.forEach((fn) => fn(configActual));
  },
  (error) => console.error("No se pudo leer la configuración:", error)
);

export function obtenerConfig() {
  return configActual;
}

export function configCargada() {
  return cargada;
}

export function alCambiarConfig(fn) {
  suscriptores.add(fn);
  if (cargada) fn(configActual);
  return () => suscriptores.delete(fn);
}

export async function guardarConfig(cambios, emailUsuario) {
  await setDoc(
    configRef,
    { ...cambios, actualizadoEn: serverTimestamp(), actualizadoPor: emailUsuario || null },
    { merge: true }
  );
}
