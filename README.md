# Creador IG · MÖÖnna

App para crear Reels de Instagram con voz en off, pensada para usarse desde el iPhone.

```
docs/            App web (GitHub Pages). Diseño MÖÖnna. Graba con el micrófono y habla con el backend.
apps-script/     Backend en Google Apps Script: ideas y transcripción con Gemini, datos en Sheets + Drive.
```

La PC (proyecto `Creador_IG`, carpeta vecina) queda como **editor de video**: cuando está encendida,
toma las grabaciones de Drive y arma los Reels con FFmpeg. (Paso 3, pendiente.)

## Puesta en marcha

### 1. Backend (Apps Script)
1. `npm install -g @google/clasp` y `clasp login` (abre el navegador; inicia sesión con tu Google).
2. En `apps-script/`: `clasp create --type webapp --title "Creador IG · MÖÖnna"` y luego `clasp push`.
3. `clasp open-script` para abrir el editor:
   - **Configuración del proyecto → Propiedades del script**: agrega `GEMINI_API_KEY`.
   - Ejecuta la función **`instalar`** y acepta los permisos. En el registro aparece el **CÓDIGO**.
   - **Implementar → Nueva implementación → Aplicación web**, ejecutar como *yo*, acceso *cualquier usuario*.
     Copia la **URL /exec**.

### 2. App web (GitHub Pages)
1. Sube este repositorio a GitHub y activa Pages desde la carpeta `/docs` de la rama `main`.
2. Abre la URL de Pages en el iPhone, pega la URL /exec y el CÓDIGO, y dale a **Conectar**.
3. Compartir → **Agregar a pantalla de inicio**.

## Notas
- Los datos viven en la hoja "Creador IG · MÖÖnna" de tu Drive. El perfil de marca que lee la IA está
  en la pestaña `marca`: edítalo cuando quieras.
- La URL /exec no cambia aunque subas código nuevo con `clasp push`; solo hay que crear una
  **nueva versión** de la implementación (Implementar → Administrar implementaciones → editar → versión nueva).

## Sistema de diseño (rediseño del 2026-12-02)

Un solo archivo (`docs/index.html`) sirve teléfono y computadora. Antes de cambiar la interfaz, lee esto.

- **Estructura**: en teléfono el menú se desliza con el botón ⋯; desde 1024 px de ancho queda fijo a la
  izquierda y el contenido usa columnas (`.dos`, `.rejilla`, `.publicar`). No hay dos versiones del código.
- **Estética "Marca fuerte"** (elegida por Sebastián el 2026-12-02 entre tres opciones): el marco de la app va en
  azul marino (`--marco`): es la cabecera en teléfono y el menú en computadora. Fondo `--fondo` azul muy claro,
  tarjetas blancas, botones redondos y acentos en azul medio (`--primario`). En Hoy, "Qué sigue" continúa la
  cabecera. Comunidad Savia usa lo mismo en olivo. Restaurar la anterior: `git checkout antes-estetica-b -- docs/index.html`.
- **Tokens** (`:root`): paleta MÖÖnna (`--blue-*`, `--ink`, `--texto`, `--sutil`), estados (`--ok`, `--espera`,
  `--error` con sus fondos), radios (`--radio` 18 px, `--radio-chico` 10 px) y ancho del menú (`--lado`).
  La cuenta Comunidad Savia redefine los mismos tokens en olivo con `body.cuenta-savia`.
- **Componentes**: `.panel` (tarjeta con borde), botones por jerarquía (`.primario` uno por tarjeta, `.secundario`,
  `.sutil`, `.enlace`), `.seg` (elegir entre 2 a 4 opciones), `.filtros` (filtros con conteo), `.pildora`
  (estado: `ok`, `espera`, `mal`, `neutra`), `.vacio` (estado vacío, siempre con el botón que lo llena),
  `.esq` (esqueleto de carga), `.confirmar` (confirmación dentro de la tarjeta) y `#toast` (aviso breve).
- **Reglas fijas**: nunca `confirm()`, `alert()` ni `prompt()`; todo control mide 44 px o más; todo error de carga
  trae "Reintentar" (`errorEn`); toda acción termina en un aviso; el foco se ve (`:focus-visible`).
- **Pantallas**: Hoy (qué sigue, agenda del día, cifras), Ideas, Grabaciones, Publicar ahora, Proyectos
  automáticos, Historial y Eventos. Cada pantalla abre con la acción siguiente, no con datos.
- **Crear imagen** (Publicar ahora): la tarjeta se dibuja en un `<canvas>` con `dibujarTarjeta()`; es determinista
  (mismos datos, misma imagen) y no usa IA de imagen. Plantillas: frase, lista, dato. Fondos: claro, oscuro,
  color o foto (propia, o de Pixabay si `PIXABAY_API_KEY` está en Propiedades del script). La IA solo propone
  el texto (`sugerir_caption` con `imagen: true`) y el backend lo valida (`validarTarjeta_`): una cifra que no
  esté escrita en la descripción nunca se publica.
- **Pruebas**: `node pruebas/arnes.js apps-script/Code.gs` (backend con servicios de Google simulados).
- **Restaurar la interfaz anterior**: `git checkout antes-rediseno-2026-12-02 -- docs/index.html`.
