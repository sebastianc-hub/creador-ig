// Arnés local del backend del Creador IG: carga Code.gs con servicios de Google simulados y
// provoca los casos que importan al agregar cuentas. Uso: node arnes.js <ruta a Code.gs>
const fs = require('fs'), vm = require('vm');
const fuente = fs.readFileSync(process.argv[2], 'utf8');

const props = { SHEET_ID: 'hoja', FOLDER_ID: 'carpeta', TOKEN: 'secreto123', GEMINI_API_KEY: 'k'.repeat(39),
                IG_TOKEN: 'tok-moonna', IG_USER_ID: '111', IG_USERNAME: 'moonna_ig' };
const correos = [], disparadores = [], llamadasIA = [], llamadasFotos = [];
let respuestaFotos = [], githubCae = false;
let respuestaIA = () => ({ codigo: 500, texto: 'sin simular' });

function Hoja(filas) {
  const d = filas.map(f => f.slice());
  const rango = (r, c, nr = 1, nc = 1) => {
    const api = {
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (d[r - 1 + i] || [])[c - 1 + j] ?? '')),
      getValue: () => (d[r - 1] || [])[c - 1] ?? '',
      setValues: v => { v.forEach((f, i) => f.forEach((x, j) => { while (d.length < r + i) d.push([]); d[r - 1 + i][c - 1 + j] = x; })); return api; },
      setValue: v => { while (d.length < r) d.push([]); d[r - 1][c - 1] = v; return api; },
      setFontWeight: () => api, setNumberFormat: () => api, setWrap: () => api, setVerticalAlignment: () => api,
    };
    return api;
  };
  return {
    _d: d,
    getDataRange: () => rango(1, 1, d.length, Math.max(...d.map(f => f.length), 1)),
    getRange: (a, b, c, e) => typeof a === 'string' ? rango(1, 1) : rango(a, b, c, e),
    getLastColumn: () => Math.max(...d.map(f => f.length), 0),
    appendRow: f => { d.push(f.slice()); }, deleteRow: n => { d.splice(n - 1, 1); },
    setFrozenRows: () => {}, setColumnWidth: () => {},
  };
}
// Hoja "de antes": sin la columna cuenta en ningún lado.
const hojas = {
  ideas: Hoja([['id', 'creada', 'estado', 'titulo', 'pilar', 'gancho', 'guion', 'duracion_seg', 'estilo', 'visuales', 'por_que_funciona'],
               ['m1', '2026-11-20T10:00:00', 'pendiente', 'Idea vieja 1', 'p', 'g', 'guion uno', '30', 'texto', 'v', 'x'],
               ['m2', '2026-11-21T10:00:00', 'usada', 'Idea vieja 2', 'p', 'g', 'guion dos', '30', 'texto', 'v', 'x']]),
  proyectos: Hoja([['id', 'creado', 'estado', 'idea_id', 'titulo', 'estilo', 'guion', 'archivo_id', 'mime', 'nombre_archivo', 'duracion', 'texto', 'error',
                    'video_id', 'caption', 'visuales', 'gancho', 'ig_container', 'ig_media_id', 'permalink', 'publicado_en', 'narrar', 'voz',
                    'origen', 'intentos', 'historia', 'ig_historia_container', 'ig_historia_id', 'media_tipo'],
                   ['v1', '2026-11-21T13:00:00', 'publicado', 'm2', 'Idea vieja 2', 'texto', 'guion dos']]),
  publicaciones: Hoja([['fecha', 'hora', 'proyecto', 'tipo', 'resultado', 'referencia', 'motivo'],
                       ['2026-11-30', '05:50', 'pronostico', 'historia', 'publicado', 'url', 'corrida']]),
  marca: Hoja([['PERFIL MOONNA DE PRUEBA']]),
  eventos: Hoja([['id', 'fecha', 'nombre', 'tipo', 'hora_inicio', 'hora_fin', 'zona', 'impacto', 'notas']]),
};
const p2 = n => String(n).padStart(2, '0');
function fmt(f, zona, patron) {
  const d = new Date(f.getTime() - 6 * 3600 * 1000); // America/Mexico_City sin horario de verano
  const m = { yyyy: d.getUTCFullYear(), MM: p2(d.getUTCMonth() + 1), dd: p2(d.getUTCDate()), HH: p2(d.getUTCHours()), mm: p2(d.getUTCMinutes()), ss: p2(d.getUTCSeconds()) };
  if (patron === 'H') return String(d.getUTCHours()); if (patron === 'm') return String(d.getUTCMinutes());
  if (patron.startsWith('EEEE')) return 'martes 1 diciembre 2026';
  return patron.replace(/'T'/g, 'T').replace(/yyyy|MM|dd|HH|mm|ss/g, k => m[k]);
}
const entorno = {
  console, JSON, Math, Date, Object, Array, String, Number, RegExp, Error, encodeURIComponent,
  PropertiesService: { getScriptProperties: () => ({
    getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; },
    setProperties: o => Object.assign(props, o), deleteProperty: k => { delete props[k]; } }) },
  SpreadsheetApp: { openById: () => ({ getSheetByName: n => hojas[n] || null, insertSheet: n => (hojas[n] = Hoja([[]])) }) },
  Utilities: { formatDate: fmt, getUuid: () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, () => Math.floor(Math.random() * 16).toString(16)),
    parseDate: s => new Date(s + '-06:00'), base64Encode: () => 'AAAA', base64Decode: () => [1, 2, 3], sleep: () => {}, newBlob: () => ({}) },
  ScriptApp: { newTrigger: f => { const t = { timeBased: () => t, after: () => t, everyDays: () => t, atHour: () => t, nearMinute: () => t, inTimezone: () => t,
                 create: () => { disparadores.push(f); } }; return t; }, getProjectTriggers: () => [], deleteTrigger: () => {}, getOAuthToken: () => 'o' },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
  MailApp: { sendEmail: (a, asunto) => { correos.push(asunto); } },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'yo@ejemplo.test' }) },
  Logger: { log: () => {} },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ setMimeType: () => ({ texto: t }) }) },
  DriveApp: { getFileById: () => ({ setTrashed: () => {} }), getFolderById: () => ({}), Access: {}, Permission: {} },
  UrlFetchApp: { fetch: (url, o) => {
    if (url.includes('generativelanguage')) { llamadasIA.push(JSON.parse(o.payload)); const r = respuestaIA();
      return { getResponseCode: () => r.codigo, getContentText: () => r.texto }; }
    if (url.includes('api.github.com')) return githubCae
      ? { getResponseCode: () => 500, getContentText: () => JSON.stringify({ message: 'Failed to run workflow dispatch' }) }
      : { getResponseCode: () => 204, getContentText: () => '' };
    if (url.startsWith('https://pixabay.com/api/')) { llamadasFotos.push(url); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ hits: respuestaFotos }) }; }
    if (url.startsWith('https://pixabay.com/get/')) return { getResponseCode: () => 200, getBlob: () => ({ getBytes: () => [1, 2, 3], getContentType: () => 'image/jpeg' }) };
    throw new Error('llamada externa no simulada: ' + url.slice(0, 60)); } },
};
vm.createContext(entorno);
vm.runInContext(fuente + '\n;this.__api = { doGet, doPost, reelDiario, verificarReel, avisarSinAprobadas, asegurarColumnas_, CUENTAS, lanzarPronostico_, relanzarPronostico };', entorno);
const A = entorno.__api;
const get = (accion, cuenta, extra = {}) => JSON.parse(A.doGet({ parameter: Object.assign({ token: 'secreto123', accion }, cuenta ? { cuenta } : {}, extra) }).texto);
const post = (accion, cuenta, cuerpo = {}) => JSON.parse(A.doPost({ parameter: Object.assign({ token: 'secreto123', accion }, cuenta ? { cuenta } : {}),
  postData: { contents: JSON.stringify(Object.assign({ accion }, cuerpo)) } }).texto);
const iaOk = obj => () => ({ codigo: 200, texto: JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }) });

let fallos = 0;
const ok = (cond, nombre) => { console.log((cond ? 'OK    ' : 'FALLA ') + nombre); if (!cond) fallos++; };

// 1. Lo viejo (sin columna cuenta) sigue siendo de MÖÖnna
ok(get('ideas').length === 2, 'sin parámetro cuenta: las 2 ideas viejas (como la app actual en caché)');
ok(get('ideas', 'moonna').length === 2 && get('ideas', 'savia').length === 0, 'ideas viejas: 2 en moonna, 0 en savia');
ok(get('proyectos', 'savia').length === 0 && get('proyectos', 'moonna').length === 1, 'grabaciones viejas solo en moonna');
ok(get('ideas', 'otra_cosa').length === 2, 'cuenta desconocida cae en moonna (no truena)');
ok(get('ping', 'moonna').instagram === 'moonna_ig' && get('ping', 'savia').instagram === '', 'ping: Instagram por cuenta');
ok(get('ideas', 'savia', { token: 'malo' }).error === 'Código incorrecto', 'sin código correcto no entra');

// 2. Ideas de Comunidad Savia
respuestaIA = iaOk([{ titulo: 'Cobrar sin pena', pilar: 'Vida de consultorio', gancho: 'g', guion: 'Guion de prueba de la comunidad.', duracion_seg: 30, estilo: 'stock', visuales: 'v', por_que_funciona: 'x' },
                    { titulo: 'Pregunta de colega', pilar: 'Entre colegas', gancho: 'g', guion: 'Otro guion.', duracion_seg: 25, estilo: 'texto', visuales: 'v', por_que_funciona: 'x' }]);
const nuevas = post('generar_ideas', 'savia', { cantidad: 2 });
const sis = llamadasIA[llamadasIA.length - 1].systemInstruction.parts[0].text;
ok(nuevas.length === 2 && nuevas.every(i => i.cuenta === 'savia'), 'generar_ideas en savia guarda cuenta=savia');
ok(sis.includes('Comunidad Savia') && sis.includes('REGLAS FIJAS') && !sis.includes('PERFIL MOONNA DE PRUEBA'), 'la IA recibe el perfil de Savia y sus reglas fijas, no el de MÖÖnna');
ok(!!hojas.marca_savia && String(hojas.marca_savia._d[0][0]).includes('Comunidad Savia'), 'la pestaña marca_savia se crea sola');
ok(!llamadasIA[llamadasIA.length - 1].contents[0].parts[0].text.includes('Idea vieja'), 'las ideas de MÖÖnna no se mezclan en "ya usadas" de Savia');
ok(get('ideas', 'savia').length === 2 && get('ideas', 'moonna').length === 2, 'cada cuenta ve solo sus ideas');
post('generar_ideas', 'moonna', { cantidad: 2 });
ok(llamadasIA[llamadasIA.length - 1].systemInstruction.parts[0].text.includes('PERFIL MOONNA DE PRUEBA') && !llamadasIA[llamadasIA.length - 1].systemInstruction.parts[0].text.includes('REGLAS FIJAS'), 'MÖÖnna sigue con su perfil y sin las reglas de salud');
ok(get('ideas', 'moonna').length === 4, 'las ideas nuevas de MÖÖnna quedan en moonna');

// 3. Guion propio con la IA caída: no se pierde y queda en su cuenta
respuestaIA = () => ({ codigo: 500, texto: 'caída' });
const g = post('guion_a_idea', 'savia', { guion: 'Este es un guion propio para la comunidad de colegas de San Luis, escrito a mano.', aprobar: true });
ok(g.ok && g.idea.cuenta === 'savia' && g.idea.estado === 'aprobada', 'guion propio con IA caída se guarda en savia y aprobado');

// 4. Narrar: la grabación hereda la cuenta y el editor la recibe
const pr = post('narrar_idea', 'savia', { idea_id: nuevas[0].id });
ok(pr.cuenta === 'savia' && pr.voz === 'Aoede', 'narrar_idea hereda cuenta=savia y la voz por defecto');
const cola = get('cola_render').pendientes;
ok(cola.length === 1 && cola[0].cuenta === 'savia', 'cola_render entrega la cuenta al editor');
ok(get('proyectos', 'moonna').length === 1 && get('proyectos', 'savia').length === 1, 'grabaciones separadas por cuenta');

// 5. Publicar sin Instagram conectado en Savia: error claro, nada sale a la cuenta de MÖÖnna
hojas.proyectos._d[2][2] = 'listo'; hojas.proyectos._d[2][13] = 'video123';
const e1 = post('publicar', 'savia', { id: pr.id });
ok(/Comunidad Savia todavía no está conectada/.test(e1.error || ''), 'publicar en savia sin conectar: error claro');
const e2 = post('publicar_manual', 'savia', { base64: 'A'.repeat(2000), mime: 'image/jpeg', tipo: 'post' });
ok(/Comunidad Savia todavía no está conectada/.test(e2.error || ''), 'publicar ahora en savia sin conectar: error claro');

// 6. Rutinas: Savia sin conectar no genera correos ni proyectos
hojas.proyectos._d[2][2] = 'por_editar';
correos.length = 0; A.reelDiario();
ok(correos.length === 1 && correos[0].startsWith('[Creador IG] Hoy no sale Reel'), 'reelDiario: solo avisa de MÖÖnna (sin aprobadas); Savia sin conectar no manda correo');
correos.length = 0; A.avisarSinAprobadas();
ok(correos.length === 1 && !correos[0].includes('Savia'), 'aviso de las 20:00: solo MÖÖnna');

// 7. Savia conectada: su Reel diario corre y un fallo terminal avisa UNA sola vez
props.IG_TOKEN_SAVIA = 'tok-savia'; props.IG_USER_ID_SAVIA = '222'; props.IG_USERNAME_SAVIA = 'comunidadsavia';
ok(get('ping', 'savia').instagram === 'comunidadsavia', 'ping savia ya muestra su usuario');
correos.length = 0; disparadores.length = 0; A.reelDiario();
const diario = get('proyectos', 'savia').find(x => x.origen === 'diario');
ok(!!diario && diario.cuenta === 'savia' && disparadores.includes('verificarReel'), 'reelDiario crea el proyecto diario de savia y programa la verificación');
A.reelDiario();
ok(get('proyectos', 'savia').filter(x => x.origen === 'diario').length === 1, 'reelDiario dos veces el mismo día no duplica');
const fila = hojas.proyectos._d.find(f => f[0] === diario.id), cab = hojas.proyectos._d[0];
fila[cab.indexOf('estado')] = 'error_video'; fila[cab.indexOf('intentos')] = '1'; fila[cab.indexOf('error')] = 'ffmpeg';
correos.length = 0; A.verificarReel(); A.verificarReel(); A.verificarReel();
ok(correos.filter(c => c.includes('Comunidad Savia')).length === 1, 'fallo terminal del Reel de Savia: un solo correo aunque se verifique tres veces');
const hs = get('historial', 'savia'), hm = get('historial', 'moonna');
ok(hs.length > 0 && hs.every(r => r.cuenta === 'savia') && hm.some(r => r.proyecto === 'pronostico'), 'historial separado; el pronóstico viejo queda en moonna');
post('registrar', '', { proyecto: 'pronostico', tipo: 'historia', resultado: 'publicado' });
ok(get('historial', 'savia').every(r => r.proyecto !== 'pronostico'), 'lo que registra el pronóstico (sin cuenta) no aparece en savia');

// 8. Voz por cuenta
post('voz_guardar', 'savia', { voz: 'Zephyr' });
ok(get('voces', 'savia').defecto === 'Zephyr' && get('voces', 'moonna').defecto === 'Aoede', 'la voz de savia no cambia la de moonna');

// 9. Crear imagen: la IA propone el contenido de la tarjeta y el backend lo valida
respuestaIA = iaOk({ caption: 'Texto de prueba.', hashtags: [{ tag: 'automatizacion', tipo: 'amplio' }],
  imagen: { plantilla: 'dato', etiqueta: 'Antes vs. ahora', titular: 'Menos horas en el catálogo.', apoyo: 'Medido en una semana', cifra: '70%', puntos: ['a'], busqueda: 'office desk!!' } });
let s9 = post('sugerir_caption', 'moonna', { descripcion: 'Un script que ordena el catálogo', imagen: true });
ok(s9.imagen.plantilla === 'frase' && s9.imagen.cifra === '', 'cifra que no está en la descripción: la tarjeta baja de "dato" a "frase" (no se publica un número inventado)');
ok(s9.imagen.titular === 'Menos horas en el catálogo' && s9.imagen.busqueda === 'office desk', 'titular sin punto final y búsqueda saneada');
s9 = post('sugerir_caption', 'moonna', { descripcion: 'Bajé 70% el tiempo de captura del catálogo', imagen: true });
ok(s9.imagen.plantilla === 'dato' && s9.imagen.cifra === '70%', 'cifra presente en la descripción: se conserva "dato"');
respuestaIA = iaOk({ caption: 'x', hashtags: [], imagen: { plantilla: 'lista', titular: 'Tres pasos', puntos: ['uno'] } });
ok(post('sugerir_caption', 'moonna', { descripcion: 'pasos', imagen: true }).imagen.plantilla === 'frase', 'lista con un solo punto baja a "frase"');
respuestaIA = iaOk({ caption: 'x', hashtags: [], imagen: { plantilla: 'borrar_todo', titular: '' } });
s9 = post('sugerir_caption', 'moonna', { descripcion: 'mi descripción', imagen: true });
ok(s9.imagen.plantilla === 'frase' && s9.imagen.titular === 'mi descripción', 'plantilla desconocida y titular vacío: valores seguros');
ok(post('sugerir_caption', 'moonna', { descripcion: 'sin tarjeta' }).imagen === undefined, 'sin pedir imagen no se devuelve tarjeta (la app vieja en caché no cambia)');
let vistos = 0;
respuestaIA = () => (vistos++ === 0
  ? iaOk({ caption: 'Mucha chamba esta semana.', hashtags: [], imagen: { plantilla: 'frase', titular: 'La neta del catálogo' } })()
  : iaOk({ caption: 'Mucho trabajo esta semana.', hashtags: [], imagen: { plantilla: 'frase', titular: 'La verdad del catálogo' } })());
s9 = post('sugerir_caption', 'moonna', { descripcion: 'catálogo', imagen: true });
ok(vistos === 2 && s9.caption === 'Mucho trabajo esta semana.' && s9.imagen.titular === 'La verdad del catálogo', 'modismos en caption o en la tarjeta: una reescritura en neutro');

// 10. Fotos de fondo: sin llave lo dice; con llave, solo por palabras o por id (nunca por URL)
ok(/PIXABAY_API_KEY/.test(post('fotos_buscar', 'moonna', { q: 'office' }).error || ''), 'sin PIXABAY_API_KEY: error claro, no truena');
ok(get('ping', 'moonna').fotos === false && get('ping', 'moonna').clave === undefined, 'ping: fotos=false sin llave y ya no expone parte de la llave de Gemini');
props.PIXABAY_API_KEY = 'pix-123';
respuestaFotos = [{ id: 77, previewURL: 'https://cdn.pixabay.com/p.jpg', imageWidth: 3000, imageHeight: 4000, largeImageURL: 'https://pixabay.com/get/abc_1280.jpg' }];
const f10 = post('fotos_buscar', 'moonna', { q: 'office <script> desk' });
ok(f10.fotos.length === 1 && f10.fotos[0].id === '77' && f10.fotos[0].url === undefined, 'fotos_buscar devuelve id y miniatura, no direcciones para descargar');
ok(/q=office%20script%20desk/.test(llamadasFotos[llamadasFotos.length - 1]), 'la búsqueda se sanea antes de ir a Pixabay');
ok(post('foto_traer', 'moonna', { id: '77' }).base64 === 'AAAA', 'foto_traer por id devuelve la imagen');
ok(post('foto_traer', 'moonna', { id: 'https://evil.test/x' }).error === 'Foto inválida', 'foto_traer rechaza cualquier cosa que no sea un id numérico');
respuestaFotos = [{ id: 78, largeImageURL: 'https://otro-sitio.test/get/x.jpg' }];
ok(post('foto_traer', 'moonna', { id: '78' }).error === 'No se encontró esa foto', 'foto_traer no descarga de un dominio que no sea pixabay.com');
ok(get('ping', 'moonna').fotos === true, 'ping: fotos=true con la llave puesta');

// 11. GitHub rechaza el disparo del pronóstico (caso real 30-nov-2026): se relanza una vez; solo el segundo fallo avisa
props.GITHUB_TOKEN = 'gh-123';
const filasPron = () => hojas.publicaciones._d.filter(f => f[2] === 'pronostico').map(f => f[4]);
githubCae = true; correos.length = 0; disparadores.length = 0;
let antes = filasPron().length;
A.lanzarPronostico_('05:45', false);
ok(filasPron().slice(antes).join() === 'reintentando' && correos.length === 0 && disparadores.includes('relanzarPronostico') && props.PRON_RELANZAR === '05:45',
   'primer rechazo: anota "reintentando", programa el relanzamiento y NO manda correo');
githubCae = false; antes = filasPron().length; disparadores.length = 0;
A.relanzarPronostico();
ok(filasPron().slice(antes).join() === 'lanzado' && props.PRON_RELANZAR === undefined && disparadores.includes('verificarPronostico') && correos.length === 0,
   'relanzamiento con GitHub de vuelta: lanzado, verificación programada, sin correo');
githubCae = true; antes = filasPron().length; correos.length = 0; disparadores.length = 0;
A.lanzarPronostico_('13:00', false); A.relanzarPronostico();
ok(filasPron().slice(antes).join() === 'reintentando,falló' && correos.length === 1 && !disparadores.includes('verificarPronostico'),
   'GitHub sigue caído: segundo fallo anota "falló" y manda UN correo');
A.relanzarPronostico();
ok(filasPron().length === antes + 2, 'relanzar sin nada pendiente no hace nada');
githubCae = false;

console.log(fallos ? '\n' + fallos + ' FALLAS' : '\nTodo pasó.');
process.exit(fallos ? 1 : 0);
