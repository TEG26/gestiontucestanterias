// =====================================================================
// Panel "Datos y configuración"
// =====================================================================

import { auth } from "./firebase-config.js";
import { EMAILS_AUTORIZADOS } from "./whitelist.js";
import { alCambiarConfig, obtenerConfig, guardarConfig, MODELOS_IA, MODELO_IA_POR_DEFECTO } from "./config-app.js";
import { probarConexionIA } from "./ia-claude.js";

const estadoIA = document.getElementById("config-ia-estado");
const inputApiKey = document.getElementById("config-api-key");
const btnVerApiKey = document.getElementById("btn-ver-api-key");
const selectModelo = document.getElementById("config-modelo");
const errorIA = document.getElementById("config-ia-error");
const okIA = document.getElementById("config-ia-ok");
const btnGuardarIA = document.getElementById("btn-guardar-ia");
const btnProbarIA = document.getElementById("btn-probar-api-key");
const btnQuitarIA = document.getElementById("btn-quitar-api-key");

const inputRazonSocial = document.getElementById("config-razon-social");
const inputCuit = document.getElementById("config-cuit");
const errorEmpresa = document.getElementById("config-empresa-error");
const okEmpresa = document.getElementById("config-empresa-ok");
const btnGuardarEmpresa = document.getElementById("btn-guardar-empresa");

const listaUsuarios = document.getElementById("config-usuarios");

selectModelo.innerHTML = MODELOS_IA.map((m) => `<option value="${m.id}">${m.nombre}</option>`).join("");

listaUsuarios.innerHTML = EMAILS_AUTORIZADOS.map((e) => `<li>${e}</li>`).join("");

function mostrarMensaje(el, texto) {
  el.textContent = texto;
  el.hidden = !texto;
}

function limpiarMensajesIA() {
  mostrarMensaje(errorIA, "");
  mostrarMensaje(okIA, "");
}

function finDeClave(clave) {
  return clave ? clave.slice(-4) : "";
}

// La clave guardada nunca se vuelve a mostrar completa en pantalla:
// solo los últimos 4 caracteres para reconocerla.
alCambiarConfig((config) => {
  const clave = (config.anthropicApiKey || "").trim();
  if (clave) {
    estadoIA.textContent = `✓ Clave cargada (termina en …${finDeClave(clave)}). Para cambiarla, pegá una nueva y guardá.`;
    estadoIA.className = "estado-config activo";
    inputApiKey.placeholder = "Dejar vacío para mantener la clave actual";
  } else {
    estadoIA.textContent = "Sin clave cargada: la lectura de facturas está desactivada.";
    estadoIA.className = "estado-config inactivo";
    inputApiKey.placeholder = "sk-ant-…";
  }
  if (document.activeElement !== selectModelo) {
    selectModelo.value = MODELOS_IA.some((m) => m.id === config.modeloIA) ? config.modeloIA : MODELO_IA_POR_DEFECTO;
  }
  if (document.activeElement !== inputRazonSocial) inputRazonSocial.value = config.empresaRazonSocial || "";
  if (document.activeElement !== inputCuit) inputCuit.value = config.empresaCuit || "";
});

btnVerApiKey.addEventListener("click", () => {
  const oculto = inputApiKey.type === "password";
  inputApiKey.type = oculto ? "text" : "password";
  btnVerApiKey.textContent = oculto ? "Ocultar" : "Mostrar";
});

function validarFormatoClave(clave) {
  if (!clave.startsWith("sk-ant-")) {
    return "La clave debería empezar con «sk-ant-». Revisá que la hayas copiado completa.";
  }
  if (/\s/.test(clave)) return "La clave no puede tener espacios.";
  return "";
}

btnGuardarIA.addEventListener("click", async () => {
  limpiarMensajesIA();
  const nueva = inputApiKey.value.trim();
  const cambios = { modeloIA: selectModelo.value };
  if (nueva) {
    const problema = validarFormatoClave(nueva);
    if (problema) return mostrarMensaje(errorIA, problema);
    cambios.anthropicApiKey = nueva;
  }
  btnGuardarIA.disabled = true;
  try {
    await guardarConfig(cambios, auth.currentUser?.email);
    inputApiKey.value = "";
    inputApiKey.type = "password";
    btnVerApiKey.textContent = "Mostrar";
    mostrarMensaje(okIA, nueva ? "Clave guardada. Tocá «Probar conexión» para verificarla." : "Modelo guardado.");
  } catch (e) {
    console.error(e);
    mostrarMensaje(errorIA, "No se pudo guardar. Probá de nuevo.");
  } finally {
    btnGuardarIA.disabled = false;
  }
});

btnProbarIA.addEventListener("click", async () => {
  limpiarMensajesIA();
  // Se prueba lo que está escrito (si hay algo) o la clave ya guardada.
  const escrita = inputApiKey.value.trim();
  if (escrita) {
    const problema = validarFormatoClave(escrita);
    if (problema) return mostrarMensaje(errorIA, problema);
  }
  btnProbarIA.disabled = true;
  btnProbarIA.textContent = "Probando…";
  try {
    await probarConexionIA({ apiKey: escrita || undefined, modelo: selectModelo.value });
    mostrarMensaje(
      okIA,
      escrita
        ? "✓ La clave funciona. Ahora tocá «Guardar» para dejarla cargada."
        : "✓ Conexión correcta: la lectura de facturas está lista para usar."
    );
  } catch (e) {
    mostrarMensaje(errorIA, e.message || "No se pudo conectar.");
  } finally {
    btnProbarIA.disabled = false;
    btnProbarIA.textContent = "Probar conexión";
  }
});

btnQuitarIA.addEventListener("click", async () => {
  limpiarMensajesIA();
  if (!obtenerConfig().anthropicApiKey) return mostrarMensaje(errorIA, "No hay ninguna clave cargada.");
  if (!confirm("¿Quitar la clave de IA? La lectura de facturas quedará desactivada hasta cargar otra.")) return;
  try {
    await guardarConfig({ anthropicApiKey: "" }, auth.currentUser?.email);
    mostrarMensaje(okIA, "Clave quitada.");
  } catch (e) {
    console.error(e);
    mostrarMensaje(errorIA, "No se pudo quitar la clave. Probá de nuevo.");
  }
});

btnGuardarEmpresa.addEventListener("click", async () => {
  mostrarMensaje(errorEmpresa, "");
  mostrarMensaje(okEmpresa, "");
  const razonSocial = inputRazonSocial.value.trim();
  const cuit = inputCuit.value.trim();
  if (!razonSocial) return mostrarMensaje(errorEmpresa, "Ingresá la razón social.");
  if (cuit && !/^\d{2}-?\d{8}-?\d$/.test(cuit)) {
    return mostrarMensaje(errorEmpresa, "El CUIT debe tener 11 números (ej. 30-12345678-9).");
  }
  btnGuardarEmpresa.disabled = true;
  try {
    await guardarConfig({ empresaRazonSocial: razonSocial, empresaCuit: cuit }, auth.currentUser?.email);
    mostrarMensaje(okEmpresa, "Datos guardados.");
  } catch (e) {
    console.error(e);
    mostrarMensaje(errorEmpresa, "No se pudo guardar. Probá de nuevo.");
  } finally {
    btnGuardarEmpresa.disabled = false;
  }
});
