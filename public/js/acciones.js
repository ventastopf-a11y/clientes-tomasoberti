// Registro de acciones de los botones (data-act="…") y del refresco de pantalla.
// Cada pantalla registra las suyas; app.js escucha los clics y llama a la que corresponda.
export const acciones = {};
export const registrar = obj => Object.assign(acciones, obj);
// app.js reemplaza estas funciones al arrancar
export const ui = {
  refrescar: async () => {},   // vuelve a leer la cartera y redibuja la pantalla y la ficha abierta
  irA: () => {},               // cambia de pestaña: ui.irA('movimientos', { q: 'nombre' })
};
