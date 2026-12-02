/**
 * Creador IG · MÖÖnna — backend en Apps Script.
 *
 * Qué hace:
 *   - Guarda ideas y grabaciones en una Google Sheet y los audios en una carpeta de Drive.
 *   - Genera ideas y transcribe audios con Gemini (nivel gratis).
 *   - Expone una API JSON que usa la app web (GitHub Pages) desde el iPhone.
 *
 * Primera vez (una sola vez, desde el editor de Apps Script):
 *   1. Proyecto → Configuración → Propiedades del script → agrega GEMINI_API_KEY.
 *   2. Ejecuta la función `instalar` y acepta los permisos.
 *   3. Copia el CÓDIGO que imprime en el registro: lo pide la app la primera vez que la abres.
 *   4. Implementar → Nueva implementación → Aplicación web → "Cualquier usuario" → copia la URL /exec.
 */

const PROPS = PropertiesService.getScriptProperties();
const TZ = 'America/Mexico_City';
// gemini-flash-latest se satura seguido en el nivel gratis: alternamos con la versión lite.
const MODELOS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-flash-lite-latest'];

const COLUMNAS = {
  ideas: ['id', 'creada', 'estado', 'titulo', 'pilar', 'gancho', 'guion', 'duracion_seg', 'estilo', 'visuales', 'por_que_funciona', 'cuenta'],
  proyectos: ['id', 'creado', 'estado', 'idea_id', 'titulo', 'estilo', 'guion', 'archivo_id', 'mime', 'nombre_archivo', 'duracion', 'texto', 'error',
              'video_id', 'caption', 'visuales', 'gancho',
              'ig_container', 'ig_media_id', 'permalink', 'publicado_en',
              'narrar', 'voz',
              'origen', 'intentos', 'historia', 'ig_historia_container', 'ig_historia_id', 'media_tipo', 'cuenta'],
};

// ============================================================
// Cuentas (una app, varios perfiles de Instagram)
// ============================================================
//
// Cada cuenta tiene su perfil de marca (una pestaña de la hoja), su Instagram (propiedades del script
// con sufijo) y su cola de ideas y grabaciones (columna `cuenta`; vacía = moonna, lo anterior a diciembre 2026).
// Para agregar otra cuenta: una entrada aquí, su perfil inicial y un apartado en el menú de la app.
const CUENTAS = {
  moonna: {
    nombre: 'MÖÖnna', hoja: 'marca', sufijo: '',
    pistas: 'MÖÖnna, automatizar, IA, bot, DM',
    reglas: '',
    hashtags: '"amplio" (2 o 3: mucho volumen, como automatizacion, inteligenciaartificial, emprendedoresmx), ' +
      '"tema" (4 o 5: específicos de lo que muestra la publicación, donde hay menos competencia y llega a quien sí busca eso), ' +
      '"local" (1 o 2: ciudad o país, como sanluispotosi, mexico, pymesmx) y "marca" (1: moonna). ',
  },
  savia: {
    nombre: 'Comunidad Savia', hoja: 'marca_savia', sufijo: '_SAVIA',
    pistas: 'Comunidad Savia, Savia, nutrióloga, nutriólogo, consultorio, cédula, San Luis Potosí, colegas, referidos',
    // Cuenta de salud: estas reglas van siempre, aunque alguien las borre del perfil editable.
    reglas: '\n\nREGLAS FIJAS DE ESTA CUENTA (comunidad de profesionales de la salud; mandan sobre todo lo anterior):\n' +
      '- Le hablas a profesionales de la salud, de colega a colega. Nunca das consejo clínico al público: ni dietas, ' +
      'ni porciones, ni suplementos, ni dosis, ni diagnósticos, ni "qué comer para".\n' +
      '- Nunca prometes pacientes, ingresos ni resultados, y nunca inventas miembros, cifras, testimonios ni casos.\n' +
      '- No nombras a otras plataformas ni directorios por su marca; se dice "los directorios de paga".\n' +
      '- Nada de fotos de antes y después, ni datos de pacientes, ni casos reconocibles.\n' +
      '- Usa solo los pilares y series de ESTE perfil; ignora ejemplos de series de otras cuentas.',
    hashtags: '"amplio" (2 o 3: mucho volumen, como nutriologos, profesionalesdelasalud, consultorio), ' +
      '"tema" (4 o 5: específicos de lo que muestra la publicación, donde hay menos competencia y llega a quien sí busca eso), ' +
      '"local" (1 o 2: sanluispotosi, slp, saludslp) y "marca" (1: comunidadsavia). ',
  },
};

/** La hoja se creó antes de que existieran las cuentas: la primera llamada después de publicar esta versión
 *  agrega la columna `cuenta` donde falta. Se anota en una propiedad para no revisar la hoja en cada llamada. */
const ESQUEMA = '2';
function asegurarEsquema_() {
  if (PROPS.getProperty('ESQUEMA') === ESQUEMA) return;
  asegurarColumnas_();
  asegurarHojaPublicaciones_();
  PROPS.setProperty('ESQUEMA', ESQUEMA);
}

/** Normaliza el nombre de la cuenta; vacío o desconocido = moonna (así lo viejo sigue funcionando). */
function cuenta_(c) {
  c = String(c || '').toLowerCase().trim();
  return CUENTAS[c] ? c : 'moonna';
}

function deCuenta_(filas, cta) {
  return filas.filter(x => cuenta_(x.cuenta) === cta);
}

/** Credenciales de Instagram de una cuenta (propiedades del script; nunca en el código ni en la hoja). */
function ig_(c) {
  const s = CUENTAS[cuenta_(c)].sufijo;
  return { id: PROPS.getProperty('IG_USER_ID' + s) || '', token: PROPS.getProperty('IG_TOKEN' + s) || '',
           usuario: PROPS.getProperty('IG_USERNAME' + s) || '' };
}

/** Las rutinas automáticas (Reel diario y sus avisos) solo corren en cuentas con Instagram conectado. */
function cuentasActivas_() {
  return Object.keys(CUENTAS).filter(c => c === 'moonna' || !!ig_(c).token);
}

function vozDefecto_(c) {
  return PROPS.getProperty('VOZ_DEFAULT' + CUENTAS[cuenta_(c)].sufijo) || PROPS.getProperty('VOZ_DEFAULT') || VOZ_INICIAL;
}
// media_tipo: 'imagen' | 'video' (vacío = video armado por el editor). Estado 'solo_historia' = subido a mano solo como historia.
// origen: 'diario' cuando lo creó la rutina del Reel diario. historia: '' | publicando | publicada | error.

// Estados de un proyecto:
//   transcribiendo → transcrito → por_editar → editando → listo → publicando → publicado
//   y "error" / "error_video" / "error_publicar" cuando algo falla.

const GRAPH = 'https://graph.facebook.com/v23.0';

const SISTEMA = `Eres el estratega de contenido de Instagram de la marca descrita abajo.
Propones ideas para Reels de 20 a 45 segundos que el dueño grabará SOLO CON SU VOZ
(el video se arma después con subtítulos y visuales automáticos).

Reglas:
- El gancho debe atrapar en los primeros 2 segundos, pero sin gritar ni sonar a anuncio: una
  situación concreta y reconocible, una pregunta honesta o una anécdota.
- El guion se lee en voz alta de forma natural, en español neutro y claro, frases cortas, como
  una persona profesional que le explica algo a un colega de confianza (se tutea). Que suene a
  persona, no a inteligencia artificial: nada de frases hechas ("en el mundo de hoy", "¿estás
  listo para...?", "la clave es"), nada de listas de tres adjetivos, nada de superlativos vacíos.
- PROHIBIDOS los modismos y la jerga coloquial forzada (suenan a IA imitando a un mexicano):
  chamba, jale, la neta, güey, compa, chido, padrísimo, "bien padre", en chinga, changarro, friega,
  talacha, lana, varo, bronca, mamador, "cómo jala", "qué onda" y similares. Di "trabajo", "negocio",
  "de verdad", "problema", "dinero", "cómo funciona". Nada de groserías.
- Estructura: gancho → situación cotidiana con un detalle específico → el giro o la solución
  explicada en una línea → un beneficio concreto → cierre amable.
- Sin groserías ni palabras malsonantes. El humor va en la situación, no en la palabra.
- El cierre NUNCA pide "manda la palabra X" ni "escribe X por DM". Cierra con una invitación
  natural y variada: "sígueme y lo revisamos juntos", "cuéntame en comentarios si te pasa",
  "guárdalo para cuando te toque", "en el siguiente te enseño cómo".
- Distinción (lo que separa esta cuenta del montón): cada idea sale de un elemento concreto de la
  sección "Materia prima real" del perfil (proyecto propio, herramienta exacta, error, dato medido).
  Nunca inventes clientes, casos, testimonios ni cifras; si el perfil no lo dice, no existe.
- Cada guion tiene una postura (algo con lo que alguien podría no estar de acuerdo), deja UNA acción
  concreta con nombre de herramienta y paso exacto, y termina abriendo conversación con una pregunta
  real para comentarios o prometiendo el siguiente video. Usa las series del perfil cuando encajen y
  dilo en "pilar" (por ejemplo "Esto NO lo automatices").
- No repitas ideas ya usadas.
- Responde SOLO con un arreglo JSON, sin texto antes ni después.

Cada elemento del arreglo:
{"titulo": str, "pilar": str, "gancho": str, "guion": str,
 "duracion_seg": int, "estilo": str, "visuales": str, "por_que_funciona": str}

"estilo" es uno de: "stock" (clips de stock con subtítulos grandes), "ia" (imágenes
generadas con IA), "texto" (fondo de color con texto animado) o "propio" (fotos/videos
que el dueño sube). Elige el que mejor sirva a cada idea y varía entre ideas.
"visuales" describe en una línea qué se debería ver (sirve para el editor automático).

=== PERFIL DE MARCA ===
`;

const MARCA_INICIAL = `# Perfil de marca: MÖÖnna

Edita esta celda cuando quieras: es lo que la IA lee para proponerte ideas.

## Qué es MÖÖnna
Empresa de tecnología que crea soluciones hiper-automatizadas con herramientas de vanguardia (IA, bots,
automatizaciones, apps a la medida) para cualquier rubro.
Lema: "Si lo sueñas, se puede crear."
La cuenta la lleva su fundador, con voz en primera persona: alguien que de verdad construye estas cosas
y lo cuenta sin rollo técnico.

## A quién le hablamos
Profesionistas, emprendedores y dueños de negocios de cualquier giro (no importa la edad) que sienten que
la tecnología avanza más rápido que ellos. Les preocupa quedarse desactualizados, perder tiempo en tareas
repetitivas o que la competencia los rebase. Quieren saber qué pueden aplicar YA, sin ser programadores.

## Objetivo de la cuenta
Todo a la vez: entretener, construir comunidad, posicionar a MÖÖnna como referente en hiper-automatización
y generar clientes. Primero que entretenga y aporte; la venta llega sola.

## Tono de voz
Español neutro y claro, como lo escribiría una persona profesional que le explica algo a un colega de
confianza: se tutea, frases cortas, directo, sin tecnicismos sin explicar. Sin modismos ni jerga coloquial
forzada (chamba, jale, la neta, güey, compa, chido, changarro, friega, talacha, lana, bronca y similares) y
sin groserías. El humor sale de la situación, no de la palabra. Que suene a persona, no a inteligencia
artificial: nada de frases de anuncio ni de "gurú"; detalles concretos y reconocibles antes que adjetivos.

## Pilares de contenido
1. Entretenimiento con IA (pilar principal): situaciones chistosas, memes, "la IA ya es parte de tu vida
   y ni cuenta te diste", comparaciones del antes vs. ahora.
2. "Esto ya se puede automatizar": tareas de un negocio o profesión que hoy se resuelven solas
   (en cualquier rubro: doctores, abogados, tiendas, restaurantes, contadores...).
3. IA en la vida diaria / estilo de vida: cómo la IA ya está en lo cotidiano y cómo aprovecharla.
4. Detrás de cámaras de MÖÖnna: lo que construimos, proyectos, retos y aprendizajes.
5. Noticias y herramientas nuevas: lo nuevo explicado en cristiano y qué significa para tu negocio.

## Lo que NO queremos
- No mostrar la cara (por ahora): todo con voz en off. El material propio son grabaciones de pantalla,
  manos, escritorio, oficina, demos de lo que construimos; nunca el rostro.
- Nada de tono de vendedor agresivo ni promesas de "hazte millonario con IA".
- Sin tecnicismos sin explicar.

## Llamado a la acción preferido
Invitaciones naturales y variadas, nunca "manda la palabra X" ni "escribe X por DM" (eso ya se prestó a burlas):
"sígueme y lo revisamos juntos", "cuéntame en comentarios si te pasa", "guárdalo para cuando te toque",
"en el siguiente te enseño cómo". Tono de invitación entre iguales, no de vendedor.`;

const MARCA_SAVIA_INICIAL = `# Perfil de marca: Comunidad Savia

Edita esta celda cuando quieras: es lo que la IA lee para proponerte ideas de la cuenta de Comunidad Savia.

## Qué es Comunidad Savia
Una red local de profesionales de la salud de San Luis Potosí, gratuita para entrar. Entre colegas se
preguntan dudas de criterio, se refieren pacientes y cada quien tiene un perfil público con cédula
verificada. Nace en nutrición y se abre después a otras especialidades.
No es la app Savia (esa es el software del consultorio): esta cuenta es de la comunidad, de las personas.
La cuenta habla en plural, de colega a colega ("nosotros", "entre colegas"), sin jerarquías.

## A quién le hablamos
Primero a nutriólogas y nutriólogos de San Luis Potosí: recién egresados que nadie encuentra todavía,
quienes atienden solos en su consultorio y no tienen a quién preguntarle un caso, y quienes pagan un
directorio y no ven llegar pacientes. Después, psicología, fisioterapia, medicina general y odontología.
Los pacientes llegan más adelante; hoy no les hablamos a ellos.

## Objetivo de la cuenta
Que un profesional de la salud de SLP sienta que aquí hay colegas, no un anuncio, y pida entrar.
Primero compañía y utilidad para el consultorio; la invitación a unirse llega sola.

## Tono de voz
Cálido, cercano y profesional, como una colega que ya pasó por lo mismo. Español neutro y claro, frases
cortas, sin modismos ni jerga coloquial forzada (chamba, la neta, güey, compa, chido, lana, bronca y
similares), sin tecnicismos de marketing y sin groserías. Humor suave que sale de la vida real del
consultorio (el paciente que cancela, la agenda en papel, cobrar la consulta). Que suene a persona.

## Pilares de contenido
1. Vida de consultorio (pilar principal): situaciones que todo profesional reconoce: cancelaciones,
   cobrar sin pena, el primer paciente, atender solo. Serie: "Nadie te lo dijo en la carrera".
2. Entre colegas: dudas de criterio profesional y de práctica (cómo referir, cuándo derivar, cómo decir
   que no), siempre sin datos de pacientes. Serie: "Pregunta de colega".
3. Empezar y crecer sin pagar de más: cómo darse a conocer en SLP, perfil profesional, cédula visible,
   referidos entre colegas. Serie: "Tu consultorio se llena de boca en boca".
4. Detrás de la comunidad: cómo se está armando, las reglas, por qué se verifica la cédula, avances.
5. San Luis Potosí: lo local (colonias, universidades, fechas del gremio como el Día del Nutriólogo).

## Materia prima real
- La comunidad está en fase de arranque: todavía NO hay cifra de miembros que presumir; no la inventes.
- Entrar no cuesta. Se pide cédula profesional y se verifica antes de activar el perfil.
- Reglas de convivencia: no se comparten datos de pacientes; las respuestas son opinión profesional.
- La comunidad la cuida MÖÖna Technologies, la empresa potosina que hace Savia.
(Agrega aquí lo que vaya pasando de verdad: primeros miembros, preguntas reales sin datos, fechas.)

## Lo que NO queremos
- Consejo clínico al público: nada de dietas, porciones, suplementos, dosis ni "qué comer para".
- Prometer pacientes, ingresos o resultados. Se promete red, perfil y referidos; nada más.
- Nombrar otras plataformas o directorios por su marca, ni hablar mal de colegas.
- Fotos de antes y después, datos de pacientes o casos reconocibles.
- Mostrar rostros (por ahora): voz en off, manos, escritorio, consultorio, ciudad.

## Llamado a la acción preferido
Invitaciones entre iguales y variadas: "cuéntanos en comentarios cómo lo resuelves tú", "guárdalo para
tu próxima consulta", "compártelo con esa colega que atiende sola", "síguenos, esto apenas empieza".
Nunca "manda la palabra X" ni "escribe X por DM".`;

// ============================================================
// Instalación (se corre una vez desde el editor)
// ============================================================

function instalar() {
  let sheetId = PROPS.getProperty('SHEET_ID');
  if (!sheetId) {
    const ss = SpreadsheetApp.create('Creador IG · MÖÖnna');
    for (const [nombre, cols] of Object.entries(COLUMNAS)) {
      const h = ss.insertSheet(nombre);
      h.getRange('A:Z').setNumberFormat('@'); // todo como texto: fechas e ids no se deforman
      h.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      h.setFrozenRows(1);
    }
    const m = ss.insertSheet('marca');
    m.getRange('A1').setValue(MARCA_INICIAL).setWrap(true).setVerticalAlignment('top');
    m.setColumnWidth(1, 720);
    ss.deleteSheet(ss.getSheets()[0]); // la "Hoja 1" vacía
    sheetId = ss.getId();
    PROPS.setProperty('SHEET_ID', sheetId);
  }

  let folderId = PROPS.getProperty('FOLDER_ID');
  if (!folderId) {
    const f = DriveApp.createFolder('Creador IG · MÖÖnna');
    f.createFolder('audios');
    f.createFolder('videos');
    folderId = f.getId();
    PROPS.setProperty('FOLDER_ID', folderId);
  }

  if (!PROPS.getProperty('TOKEN')) {
    PROPS.setProperty('TOKEN', Utilities.getUuid().replace(/-/g, '').slice(0, 20));
  }
  asegurarColumnas_();
  asegurarHojaPublicaciones_();
  asegurarHojaEventos_();
  for (const c of Object.keys(CUENTAS)) hojaMarca_(c); // crea la pestaña de perfil de cada cuenta si falta

  Logger.log('Listo.\n' +
    'Hoja: https://docs.google.com/spreadsheets/d/' + sheetId + '\n' +
    'Carpeta: https://drive.google.com/drive/folders/' + folderId + '\n' +
    'CÓDIGO para la app: ' + PROPS.getProperty('TOKEN') + '\n' +
    (PROPS.getProperty('GEMINI_API_KEY') ? 'Gemini: configurado' : 'FALTA GEMINI_API_KEY en Propiedades del script'));
}

// ============================================================
// API HTTP
// ============================================================

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!autorizado_(p.token)) return json_({ error: 'Código incorrecto' });
  const cta = cuenta_(p.cuenta);
  try {
    asegurarEsquema_();
    switch (p.accion) {
      case 'ping': {
        return json_({ ok: true, gemini: !!claveGemini_(), fotos: !!PROPS.getProperty('PIXABAY_API_KEY'),
                       cuenta: cta, instagram: ig_(cta).usuario });
      }
      case 'ideas':
        return json_(deCuenta_(tabla_('ideas'), cta).reverse()); // las más nuevas primero
      case 'proyectos':
        return json_(deCuenta_(tabla_('proyectos'), cta).reverse());
      case 'audio': {
        const pr = fila_('proyectos', p.id);
        if (!pr || !pr.archivo_id) return json_({ error: 'Sin audio' });
        const f = DriveApp.getFileById(pr.archivo_id);
        return json_({ mime: f.getMimeType(), base64: Utilities.base64Encode(f.getBlob().getBytes()) });
      }
      case 'cola_render': { // lo consulta el editor (nube o PC)
        // Un render tarda ~4 min. Si un proyecto lleva más de 60 min en "editando", el editor que lo
        // tomó murió sin avisar (o su respuesta se perdió): vuelve a la cola solo.
        const limite = Date.now() - 60 * 60 * 1000;
        const pendientes = tabla_('proyectos').filter(x => {
          if (x.estado === 'por_editar') return true;
          if (x.estado !== 'editando') return false;
          const creado = Utilities.parseDate(String(x.creado).replace(' ', 'T').slice(0, 19), TZ, "yyyy-MM-dd'T'HH:mm:ss");
          if (creado.getTime() > limite) return false;
          actualizar_('proyectos', x.id, { estado: 'por_editar', error: 'reencolado: el editor no regresó' });
          return true;
        });
        // Cada pendiente lleva su `cuenta`: el editor pinta el video con la identidad de esa cuenta.
        return json_({ pendientes: pendientes.map(x => Object.assign({}, x, { cuenta: cuenta_(x.cuenta) })), marca: marca_('moonna') });
      }
      case 'historial': { // publicaciones registradas de la cuenta, las más recientes primero
        asegurarHojaPublicaciones_();
        // Sheets puede guardar la fecha y la hora como fecha real: aquí siempre salen como AAAA-MM-DD y HH:MM.
        return json_(deCuenta_(tabla_('publicaciones'), cta).reverse().slice(0, 200).map(r => {
          const h = String(r.hora || '').match(/(\d{1,2}):(\d{2})/);
          return Object.assign({}, r, { fecha: String(r.fecha || '').slice(0, 10), hora: h ? ('0' + h[1]).slice(-2) + ':' + h[2] : String(r.hora || '') });
        }));
      }
      case 'eventos_dia': { // eventos de la pestaña `eventos` para una fecha (lo consulta el pronóstico)
        asegurarHojaEventos_();
        const f = String(p.fecha || Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')).slice(0, 10);
        return json_(tabla_('eventos').filter(e => String(e.fecha).slice(0, 10) === f && e.nombre));
      }
      case 'horarios_pronostico': // horas del día en que corre el pronóstico (hora de SLP)
        return json_({ horarios: horariosPronostico_() });
      case 'voces': // voces disponibles para narrar y la voz por defecto
        return json_({ voces: VOCES, defecto: vozDefecto_(cta) });
      case 'eventos': // todos los eventos futuros (para la app)
        asegurarHojaEventos_();
        return json_(tabla_('eventos').filter(e => e.nombre).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))));
      default:
        return json_({ error: 'Acción desconocida: ' + p.accion });
    }
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  if (!autorizado_(p.token)) return json_({ error: 'Código incorrecto' });
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (_) { return json_({ error: 'Cuerpo inválido' }); }
  // La cuenta llega en la URL (la app la manda en cada llamada). El editor no la manda: actúa por id.
  const cta = cuenta_(p.cuenta || b.cuenta);
  b.cuenta = cta;
  try {
    asegurarEsquema_();
    switch (b.accion) {
      case 'generar_ideas':
        return json_(generarIdeas_(b.tema || '', Math.min(10, Math.max(1, Number(b.cantidad) || 5)), cta));
      case 'guion_a_idea': // un guion escrito por él: la IA solo lo clasifica, el texto no se toca
        return json_(guionAIdea_(b));
      case 'estado_idea': {
        // 'aprobada' = en la cola del Reel diario (fase 4 toma la aprobada más antigua).
        if (!['pendiente', 'aprobada', 'usada', 'descartada'].includes(b.estado)) return json_({ error: 'Estado inválido' });
        if (!actualizar_('ideas', b.id, { estado: b.estado })) return json_({ error: 'Idea no encontrada' });
        return json_({ ok: true });
      }
      case 'subir_audio':
        return json_(subirAudio_(b));
      case 'narrar_idea': // sin grabación: la voz la genera la IA en el editor
        return json_(narrarIdea_(b));
      case 'registrar': { // el pronóstico (GitHub) anota su resultado en el historial
        registrar_(String(b.proyecto || 'pronostico'), String(b.tipo || 'historia'), String(b.resultado || 'desconocido'),
                   String(b.referencia || ''), String(b.motivo || ''));
        return json_({ ok: true });
      }
      case 'evento_guardar': { // la app agrega o edita un evento
        asegurarHojaEventos_();
        const ev = { id: b.id || Utilities.getUuid().slice(0, 8), fecha: String(b.fecha || '').slice(0, 10), nombre: String(b.nombre || '').trim(),
                     tipo: String(b.tipo || ''), hora_inicio: String(b.hora_inicio || ''), hora_fin: String(b.hora_fin || ''),
                     zona: String(b.zona || ''), impacto: String(b.impacto || '1'), notas: String(b.notas || '') };
        if (!ev.fecha || !ev.nombre) return json_({ error: 'Faltan fecha o nombre' });
        if (!actualizar_('eventos', ev.id, ev)) agregar_('eventos', ev);
        return json_(ev);
      }
      case 'evento_borrar': {
        asegurarHojaEventos_();
        return json_({ ok: borrar_('eventos', b.id) });
      }
      case 'retranscribir': { // una grabación atorada en "transcribiendo" vuelve a intentarlo
        const pr = fila_('proyectos', b.id);
        if (!pr || !pr.archivo_id) return json_({ error: 'Grabación no encontrada' });
        actualizar_('proyectos', b.id, { estado: 'transcribiendo', error: '' });
        ScriptApp.newTrigger('procesarPendientes').timeBased().after(1000).create();
        return json_({ ok: true });
      }
      case 'estado_proyecto': { // teléfono: "Armar video" / "Rehacer"; PC: editando / error_video
        const permitidos = ['por_editar', 'editando', 'error_video', 'transcrito', 'listo'];
        if (!permitidos.includes(b.estado)) return json_({ error: 'Estado inválido' });
        const cambios = { estado: b.estado, error: b.error || '' };
        if (!actualizar_('proyectos', b.id, cambios)) return json_({ error: 'Grabación no encontrada' });
        if (b.estado === 'por_editar') avisarEditorNube_();
        return json_({ ok: true });
      }
      case 'subir_video':
        return json_(subirVideo_(b));
      case 'guardar_caption': {
        if (!actualizar_('proyectos', b.id, { caption: String(b.caption || '').slice(0, 2200) })) return json_({ error: 'Grabación no encontrada' });
        return json_({ ok: true });
      }
      case 'publicar':
        return json_(pedirPublicacion_(b.id));
      case 'publicar_historia': // el mismo video, como historia (solo si ya está publicado como post)
        return json_(pedirHistoria_(b.id));
      case 'publicar_manual': // foto o video del teléfono, tal cual, como post / Reel / historia
        return json_(publicarManual_(b));
      case 'sugerir_caption': // Publicar ahora: texto y hashtags a partir de una descripción y, si hay, la imagen
        return json_(sugerirCaption_(b));
      case 'fotos_buscar': // Crear imagen: fotos de fondo (Pixabay) para elegir
        return json_(fotosBuscar_(b));
      case 'foto_traer':   // Crear imagen: la foto elegida, en base64, para dibujarla en el lienzo
        return json_(fotoTraer_(b));
      case 'horarios_pronostico_guardar': { // la app agrega o quita horas; aquí se recrean los disparadores
        const lista = guardarHorariosPronostico_(b.horarios);
        return json_({ ok: true, horarios: lista });
      }
      case 'voz_guardar': { // voz por defecto para todo lo que se narre de aquí en adelante
        const voz = String(b.voz || '');
        if (!VOCES.some(v => v.id === voz)) return json_({ error: 'Voz desconocida' });
        PROPS.setProperty('VOZ_DEFAULT' + CUENTAS[cta].sufijo, voz);
        return json_({ ok: true, defecto: voz });
      }
      case 'borrar_proyecto': {
        const pr = fila_('proyectos', b.id);
        if (!pr) return json_({ error: 'Grabación no encontrada' });
        if (pr.estado === 'transcribiendo') return json_({ error: 'Espera a que termine de transcribir' });
        for (const fid of [pr.archivo_id, pr.video_id]) {
          if (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (_) {} }
        }
        borrar_('proyectos', b.id);
        return json_({ ok: true });
      }
      default:
        return json_({ error: 'Acción desconocida: ' + b.accion });
    }
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

function autorizado_(token) {
  const esperado = PROPS.getProperty('TOKEN');
  return !!esperado && token === esperado;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================
// Ideas
// ============================================================

// Fechas (mes-día) que vale la pena aprovechar con contenido o promociones.
const FESTIVIDADES = [
  ['01-06', 'Día de Reyes'], ['02-14', 'San Valentín'], ['03-08', 'Día de la Mujer'],
  ['04-30', 'Día del Niño'], ['05-10', 'Día de las Madres (México)'], ['05-15', 'Día del Maestro'],
  ['06-15', 'Día del Padre (tercer domingo de junio)'], ['09-15', 'Fiestas Patrias / Grito'],
  ['10-31', 'Halloween'], ['11-02', 'Día de Muertos'], ['11-14', 'El Buen Fin'],
  ['11-28', 'Black Friday / Cyber Monday'], ['12-12', 'Posadas y cierre de año'], ['12-24', 'Navidad'],
  ['12-31', 'Año Nuevo'],
];

function festividadesProximas_(dias) {
  const hoy = new Date();
  const out = [];
  for (const [md, nombre] of FESTIVIDADES) {
    for (const anio of [hoy.getFullYear(), hoy.getFullYear() + 1]) {
      const f = new Date(anio, Number(md.slice(0, 2)) - 1, Number(md.slice(3)));
      const faltan = Math.round((f - hoy) / 86400000);
      if (faltan >= -1 && faltan <= dias) out.push(nombre + ' (en ' + Math.max(0, faltan) + ' días)');
    }
  }
  return out;
}

// Modismos que delatan "IA imitando a un mexicano". Se revisan DESPUÉS del modelo (validación determinista):
// si aparecen, se pide una reescritura en neutro una sola vez; si persisten, se marca para que él lo vea.
const MODISMOS = ['chamba', 'chambear', 'chambeando', 'jale', 'neta', 'güey', 'guey', 'wey', 'compa', 'chido', 'chida',
  'padrísimo', 'padrisimo', 'bien padre', 'chinga', 'changarro', 'friega', 'talacha', 'lana', 'varo', 'bronca', 'broncas',
  'mamador', 'mamadas', 'pinche', 'cabrón', 'cabron', 'chingón', 'chingon', 'a huevo', 'gacho', 'fregón', 'fregon',
  'morra', 'morro', 'carnal', 'jetón', 'jeton', 'desmadre', 'chale', 'qué onda', 'que onda', 'jala', 'jalar', 'jalando',
  'pachanga', 'recalentado'];

function modismos_(texto) {
  const t = ' ' + String(texto || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  return MODISMOS.filter(m => t.includes(' ' + m + ' '));
}

/** Pide al modelo reescribir un JSON sin los modismos encontrados. Devuelve el objeto o null si falla. */
function reescribirNeutro_(sistema, objeto, encontrados) {
  try {
    const texto = preguntarIA_(sistema,
      'Reescribe este contenido en español neutro, conservando sentido, estructura y campos, SIN estas palabras ni ' +
      'parecidas: ' + encontrados.join(', ') + '. Devuelve exactamente el mismo JSON con los mismos campos.\n' + JSON.stringify(objeto));
    const ini = Math.min(...['{', '['].map(c => texto.indexOf(c)).filter(i => i >= 0));
    const fin = Math.max(texto.lastIndexOf('}'), texto.lastIndexOf(']'));
    return JSON.parse(texto.slice(ini, fin + 1));
  } catch (_) { return null; }
}

function generarIdeas_(tema, cantidad, cta) {
  cta = cuenta_(cta);
  const previas = deCuenta_(tabla_('ideas'), cta).slice(-40).map(i => i.titulo); // las últimas 40 de esta cuenta
  let instruccion = 'Hoy es ' + Utilities.formatDate(new Date(), TZ, 'EEEE d MMMM yyyy') + '. Dame ' + cantidad + ' ideas nuevas.';
  if (tema.trim()) instruccion += ' Enfócate en: ' + tema.trim() + '.';
  const fiestas = festividadesProximas_(21);
  if (fiestas.length && cantidad >= 3) {
    instruccion += '\nSe acercan: ' + fiestas.join(', ') + '. Incluye al menos 1 idea que las aproveche ' +
      '(contenido con ese tema o un promocional de ' + CUENTAS[cta].nombre + ' ligado a la fecha), sin forzar el chiste.';
  }
  if (previas.length) instruccion += '\nYa usadas o propuestas (no repetir):\n- ' + previas.join('\n- ');

  const sistema = SISTEMA + marca_(cta) + CUENTAS[cta].reglas;
  const texto = preguntarIA_(sistema, instruccion);
  const ini = texto.indexOf('['), fin = texto.lastIndexOf(']');
  if (ini < 0 || fin < 0) throw new Error('La IA no devolvió una lista. Intenta de nuevo.');
  let nuevas = JSON.parse(texto.slice(ini, fin + 1));

  // Validación determinista de lenguaje: una reescritura si hay modismos; si persisten, se marca.
  const conModismos = nuevas.filter(i => modismos_([i.titulo, i.gancho, i.guion].join(' ')).length);
  if (conModismos.length) {
    const todos = [...new Set(conModismos.flatMap(i => modismos_([i.titulo, i.gancho, i.guion].join(' '))))];
    const re = reescribirNeutro_(sistema, conModismos, todos);
    if (Array.isArray(re) && re.length === conModismos.length) {
      nuevas = nuevas.map(i => conModismos.includes(i) ? re[conModismos.indexOf(i)] : i);
    }
  }
  for (const idea of nuevas) {
    const quedan = modismos_([idea.titulo, idea.gancho, idea.guion].join(' '));
    if (quedan.length) idea.por_que_funciona = 'REVISAR LENGUAJE (' + quedan.join(', ') + ') · ' + (idea.por_que_funciona || '');
  }

  const ahora = ahora_();
  for (const idea of nuevas) {
    idea.id = Utilities.getUuid().slice(0, 8);
    idea.creada = ahora;
    idea.estado = 'pendiente';
    idea.cuenta = cta;
    agregar_('ideas', idea);
  }
  return nuevas;
}

/**
 * "Pegar guion": el texto es del dueño y se respeta palabra por palabra. La IA solo deduce lo que el
 * editor necesita para armar el video (título, gancho, estilo visual, descripción de fondos, pilar).
 * Si la IA falla, la idea se guarda igual con valores por defecto: el guion nunca se pierde.
 */
function guionAIdea_(b) {
  const guion = String(b.guion || '').replace(/\r/g, '').trim();
  if (guion.length < 40) throw new Error('El guion es muy corto (mínimo unas 10 palabras).');
  if (guion.length > 2500) throw new Error('El guion es muy largo para un Reel (máximo 2,500 caracteres, ~2.5 min).');
  const palabras = guion.split(/\s+/).length;
  const idea = {
    id: Utilities.getUuid().slice(0, 8), creada: ahora_(),
    estado: b.aprobar ? 'aprobada' : 'pendiente',
    titulo: guion.split(/[.!?\n]/)[0].trim().slice(0, 60) || 'Guion propio',
    pilar: 'Guion propio', gancho: guion.split(/[.!?\n]/)[0].trim().slice(0, 140), guion: guion,
    duracion_seg: Math.round(palabras / 2.6), // ~155 palabras por minuto en voz narrada
    estilo: ['stock', 'ia', 'texto', 'propio'].includes(b.estilo) ? b.estilo : 'texto',
    visuales: '', por_que_funciona: 'Escrito por el dueño, con su voz.',
    cuenta: cuenta_(b.cuenta),
  };
  try {
    const texto = preguntarIA_(
      'Recibes un guion escrito por el dueño de la cuenta para un Reel narrado con voz en off. ' +
      'NO lo reescribas ni lo resumas. Solo devuelve un JSON con: ' +
      '"titulo" (máx. 7 palabras, sin comillas), "gancho" (la primera frase tal cual o una versión de 1 línea de la idea central, sin inventar), ' +
      '"pilar" (una de las series o pilares del perfil de marca que mejor encaje), ' +
      '"estilo" (uno de: "stock" clips de video reales, "ia" fotos ilustrativas, "texto" fondo de marca con el texto animado; elige por el contenido: ' +
      'si habla de objetos, lugares o situaciones visuales usa "stock"; si es abstracto o de opinión usa "texto"), ' +
      '"visuales" (una línea en español con 3 a 5 términos de búsqueda de clips o fotos, concretos, separados por comas, que ilustren el guion). ' +
      'Responde SOLO el JSON.\n\n=== PERFIL DE MARCA ===\n' + marca_(idea.cuenta),
      'GUION:\n' + guion);
    const ini = texto.indexOf('{'), fin = texto.lastIndexOf('}');
    const d = JSON.parse(texto.slice(ini, fin + 1));
    if (d.titulo) idea.titulo = String(d.titulo).slice(0, 60);
    if (d.gancho) idea.gancho = String(d.gancho).slice(0, 140);
    if (d.pilar) idea.pilar = String(d.pilar).slice(0, 60);
    if (!b.estilo && ['stock', 'ia', 'texto', 'propio'].includes(d.estilo)) idea.estilo = d.estilo;
    if (d.visuales) idea.visuales = String(d.visuales).slice(0, 300);
  } catch (_) { /* sin IA la idea se guarda igual */ }
  agregar_('ideas', idea);
  if (b.narrar) {
    const pr = narrarIdea_({ idea_id: idea.id, voz: b.voz || '' });
    return { ok: true, idea: idea, proyecto: pr };
  }
  return { ok: true, idea: idea };
}

/** Pestaña con el perfil de marca de la cuenta; si no existe (cuenta nueva) se crea con su texto inicial. */
function hojaMarca_(cta) {
  cta = cuenta_(cta);
  const ss = SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID'));
  let h = ss.getSheetByName(CUENTAS[cta].hoja);
  if (!h) {
    h = ss.insertSheet(CUENTAS[cta].hoja);
    h.getRange('A1').setValue(cta === 'savia' ? MARCA_SAVIA_INICIAL : MARCA_INICIAL).setWrap(true).setVerticalAlignment('top');
    h.setColumnWidth(1, 720);
  }
  return h;
}

function marca_(cta) {
  cta = cuenta_(cta);
  return String(hojaMarca_(cta).getRange('A1').getValue() || (cta === 'savia' ? MARCA_SAVIA_INICIAL : MARCA_INICIAL));
}

// ============================================================
// Grabaciones
// ============================================================

function subirAudio_(b) {
  if (!b.base64 || b.base64.length < 1000) throw new Error('El audio está vacío o es demasiado corto');
  asegurarColumnas_();
  const idea = b.idea_id ? fila_('ideas', b.idea_id) : null;
  const nombre = b.nombre || 'grabacion.wav';
  const mime = b.mime || 'audio/wav';
  const bytes = Utilities.base64Decode(b.base64);

  const id = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().slice(0, 4);
  const archivo = subcarpeta_('audios').createFile(Utilities.newBlob(bytes, mime, id + '-' + nombre));

  const proyecto = {
    id: id,
    creado: ahora_(),
    estado: 'transcribiendo',
    idea_id: idea ? idea.id : '',
    titulo: idea ? idea.titulo : 'Grabación libre',
    estilo: idea ? idea.estilo : 'texto',
    guion: idea ? idea.guion : '',
    visuales: idea ? idea.visuales : '',
    gancho: idea ? idea.gancho : '',
    archivo_id: archivo.getId(),
    mime: mime,
    nombre_archivo: nombre,
    duracion: mime === 'audio/wav' ? duracionWav_(bytes) : '',
    texto: '',
    error: '',
    cuenta: idea ? cuenta_(idea.cuenta) : cuenta_(b.cuenta),
  };
  agregar_('proyectos', proyecto);
  if (idea) actualizar_('ideas', idea.id, { estado: 'usada' });

  // La transcripción corre aparte para que la app no se quede esperando.
  ScriptApp.newTrigger('procesarPendientes').timeBased().after(1000).create();
  return proyecto;
}

function narrarIdea_(b) {
  const idea = fila_('ideas', b.idea_id);
  if (!idea) throw new Error('Idea no encontrada');
  if (!idea.guion) throw new Error('La idea no tiene guion');
  asegurarColumnas_();
  const id = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().slice(0, 4);
  const proyecto = {
    id: id, creado: ahora_(), estado: 'por_editar',
    idea_id: idea.id, titulo: idea.titulo, estilo: idea.estilo || 'texto', guion: idea.guion,
    visuales: idea.visuales || '', gancho: idea.gancho || '',
    archivo_id: '', mime: '', nombre_archivo: '', duracion: '', texto: idea.guion, error: '',
    narrar: 'si', voz: String(b.voz || vozDefecto_(idea.cuenta)),
    origen: String(b.origen || ''), intentos: '0', historia: '', ig_historia_container: '', ig_historia_id: '',
    cuenta: cuenta_(idea.cuenta), // la grabación hereda la cuenta de su idea
  };
  agregar_('proyectos', proyecto);
  actualizar_('ideas', idea.id, { estado: 'usada' });
  avisarEditorNube_();
  return proyecto;
}

function procesarPendientes() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return; // ya hay otra corrida en curso
  try {
    // Limpia los disparadores de un solo uso que ya cumplieron.
    for (const t of ScriptApp.getProjectTriggers()) {
      if (t.getHandlerFunction() === 'procesarPendientes') ScriptApp.deleteTrigger(t);
    }
    for (const pr of tabla_('proyectos')) {
      if (pr.estado === 'transcribiendo') transcribir_(pr);
    }
  } finally {
    lock.releaseLock();
  }
}

function transcribir_(pr) {
  try {
    const f = DriveApp.getFileById(pr.archivo_id);
    const mime = mimeGemini_(pr.mime || f.getMimeType());
    const prompt = 'Transcribe literalmente este audio, en español de México, respetando muletillas y ' +
      'groserías tal como se dicen. No resumas ni corrijas. Pistas de contexto (nombres y palabras ' +
      'que pueden aparecer): ' + CUENTAS[cuenta_(pr.cuenta)].pistas + '. ' +
      (pr.guion ? 'El hablante leía más o menos este guion: «' + String(pr.guion).slice(0, 700) + '». ' : '') +
      'Responde SOLO con JSON: {"texto": "...", "duracion_seg": número}';

    const texto = preguntarIA_(null, null, [
      { inlineData: { mimeType: mime, data: Utilities.base64Encode(f.getBlob().getBytes()) } },
      { text: prompt },
    ]);
    const ini = texto.indexOf('{'), fin = texto.lastIndexOf('}');
    const r = JSON.parse(texto.slice(ini, fin + 1));
    actualizar_('proyectos', pr.id, {
      estado: 'transcrito',
      texto: String(r.texto || '').trim(),
      duracion: pr.duracion || (r.duracion_seg ? Math.round(Number(r.duracion_seg)) : ''),
      error: '',
    });
  } catch (err) {
    actualizar_('proyectos', pr.id, { estado: 'error', error: String(err.message || err).slice(0, 400) });
  }
}

// ============================================================
// Video terminado (lo sube la PC)
// ============================================================

function subirVideo_(b) {
  const pr = fila_('proyectos', b.id);
  if (!pr) throw new Error('Grabación no encontrada');
  if (!b.base64 || b.base64.length < 1000) throw new Error('Video vacío');
  asegurarColumnas_();

  const bytes = Utilities.base64Decode(b.base64);
  const archivo = subcarpeta_('videos').createFile(Utilities.newBlob(bytes, 'video/mp4', pr.id + '.mp4'));
  // Con enlace para que el iPhone lo reproduzca sin iniciar sesión (va a Instagram de todos modos).
  archivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  if (pr.video_id) { try { DriveApp.getFileById(pr.video_id).setTrashed(true); } catch (_) {} }

  let caption = pr.caption || '';
  if (!caption) {
    try { caption = redactarCaption_(pr); } catch (err) { caption = ''; }
  }
  actualizar_('proyectos', pr.id, { estado: 'listo', video_id: archivo.getId(), caption: caption, error: '' });
  return { ok: true, video_id: archivo.getId(), caption: caption };
}

function redactarCaption_(pr) {
  const sistema = 'Eres community manager de la marca descrita abajo. Escribes textos de publicación (caption) ' +
    'para Reels de Instagram en español neutro y claro (se tutea; sin modismos ni jerga coloquial como chamba, la neta, ' +
    'güey, compa, chido, changarro, lana, bronca): 2 a 4 líneas con tono cercano y natural, sin groserías, ' +
    'sin frases de anuncio y SIN pedir "manda la palabra X" ni "escribe X por DM"; cierra con una invitación ' +
    'amable (seguir, comentar, guardar). Luego de 6 a 10 hashtags relevantes en una línea aparte. ' +
    'Responde SOLO con JSON: {"caption": "..."}\n\n=== MARCA ===\n' + marca_(pr.cuenta) + CUENTAS[cuenta_(pr.cuenta)].reglas;
  const texto = preguntarIA_(sistema, 'Título: ' + pr.titulo + '\nGuion/transcripción: ' + (pr.texto || pr.guion));
  const ini = texto.indexOf('{'), fin = texto.lastIndexOf('}');
  let d = JSON.parse(texto.slice(ini, fin + 1));
  const m = modismos_(d.caption);
  if (m.length) d = reescribirNeutro_(sistema, d, m) || d;
  return String(d.caption || '').trim();
}

// ============================================================
// Rutinas diarias (despertador del pronóstico + historial de publicaciones)
// ============================================================
//
// GitHub retrasa los cron horas; el disparo por API es inmediato. Este script, con sus
// propios disparadores de tiempo, lanza el pronóstico a las 5:45 (reintento 7:00; el
// candado del workflow evita duplicados) y 25 minutos después revisa en GitHub cómo
// terminó y lo anota en la pestaña `publicaciones`. Avisa por correo SOLO si falla.

const REPO_PRONOSTICO = 'sebastianc-hub/pronostico-viajes-slp';
const WORKFLOW_PRONOSTICO = 'pronostico.yml';
const COLUMNAS_PUBLICACIONES = ['fecha', 'hora', 'proyecto', 'tipo', 'resultado', 'referencia', 'motivo', 'cuenta'];

// Horarios del pronóstico (hora de SLP). Se editan desde la app; cada hora es un disparador diario.
// Apps Script dispara "cerca" de la hora (±15 min); cada corrida pronostica de esa hora en adelante.
const HORARIOS_INICIALES = ['05:45', '13:00', '18:00'];
const MAX_HORARIOS = 6;

function horariosPronostico_() {
  try {
    const l = JSON.parse(PROPS.getProperty('PRONOSTICO_HORARIOS') || 'null');
    if (Array.isArray(l) && l.length) return l;
  } catch (_) {}
  return HORARIOS_INICIALES.slice();
}

/** Valida, guarda y recrea los disparadores del pronóstico. Devuelve la lista limpia. */
function guardarHorariosPronostico_(horarios) {
  const limpios = [];
  for (const h of (Array.isArray(horarios) ? horarios : [])) {
    const m = String(h).trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) throw new Error('Hora inválida: ' + h + ' (usa HH:MM)');
    const hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) throw new Error('Hora fuera de rango: ' + h);
    const txt = ('0' + hh).slice(-2) + ':' + ('0' + mm).slice(-2);
    if (!limpios.includes(txt)) limpios.push(txt);
  }
  if (!limpios.length) throw new Error('Deja al menos un horario');
  if (limpios.length > MAX_HORARIOS) throw new Error('Máximo ' + MAX_HORARIOS + ' horarios al día');
  limpios.sort();
  PROPS.setProperty('PRONOSTICO_HORARIOS', JSON.stringify(limpios));
  instalarDisparadoresPronostico_(limpios);
  return limpios;
}

function instalarDisparadoresPronostico_(horarios) {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (['despertarPronostico', 'reintentarPronostico'].includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  }
  for (const h of horarios) {
    const [hh, mm] = h.split(':').map(Number);
    ScriptApp.newTrigger('despertarPronostico').timeBased().everyDays(1).atHour(hh).nearMinute(mm).inTimezone(TZ).create();
  }
}

/** Se corre UNA vez desde el editor (y cada vez que cambien las horas): crea los disparadores. */
function instalarRutinas() {
  asegurarHojaPublicaciones_();
  const mias = ['despertarPronostico', 'reintentarPronostico', 'verificarPronostico', 'relanzarPronostico',
                'reelDiario', 'verificarReel', 'avisarSinAprobadas'];
  for (const t of ScriptApp.getProjectTriggers()) {
    if (mias.includes(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  }
  const horarios = horariosPronostico_();
  instalarDisparadoresPronostico_(horarios);
  ScriptApp.newTrigger('reelDiario').timeBased().everyDays(1).atHour(13).nearMinute(0).inTimezone(TZ).create();
  ScriptApp.newTrigger('avisarSinAprobadas').timeBased().everyDays(1).atHour(20).nearMinute(0).inTimezone(TZ).create();
  Logger.log('Rutinas instaladas (hora de ' + TZ + '): pronóstico a las ' + horarios.join(', ') + ', Reel diario 13:00, ' +
             'aviso 20:00 si no hay ideas aprobadas. Avisos a ' + correoAvisos_());
}

/** Disparador diario (uno por horario). La franja es el horario configurado más cercano a la hora real. */
function despertarPronostico() {
  const ahora = new Date();
  const min = Number(Utilities.formatDate(ahora, TZ, 'H')) * 60 + Number(Utilities.formatDate(ahora, TZ, 'm'));
  let franja = Utilities.formatDate(ahora, TZ, 'HH:mm'), mejor = 999;
  for (const h of horariosPronostico_()) {
    const [hh, mm] = h.split(':').map(Number);
    const d = Math.abs(hh * 60 + mm - min);
    if (d < mejor && d <= 90) { mejor = d; franja = h; }
  }
  lanzarPronostico_(franja, false);
}

function lanzarPronostico_(cuando, esReintento) {
  const hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  try {
    const r = github_('POST', '/repos/' + REPO_PRONOSTICO + '/actions/workflows/' + WORKFLOW_PRONOSTICO + '/dispatches',
                      { ref: 'main', inputs: { modo: 'normal', franja: cuando } });
    if (r.codigo !== 204) throw new Error('GitHub respondió ' + r.codigo + ': ' + r.texto.slice(0, 200));
    registrar_('pronostico', 'historia', 'lanzado', '', (esReintento ? 'reintento de las ' : 'disparo de las ') + cuando);
    PROPS.setProperty('PRON_ULTIMO', JSON.stringify({ fecha: hoy, franja: cuando, lanzado: new Date().toISOString(), reintento: !!esReintento }));
    // En 25 min revisa cómo terminó.
    ScriptApp.newTrigger('verificarPronostico').timeBased().after(25 * 60 * 1000).create();
  } catch (err) {
    // GitHub a veces rechaza el disparo con un 500 pasajero (caso real: 30-nov-2026, 05:45, esa corrida
    // no salió). El primer rechazo no avisa: se relanza una vez a los 10 minutos. Solo el segundo avisa.
    if (!esReintento) {
      registrar_('pronostico', 'historia', 'reintentando', '', 'GitHub rechazó el disparo de las ' + cuando + '; se relanza en 10 min: ' + err.message);
      PROPS.setProperty('PRON_RELANZAR', cuando);
      ScriptApp.newTrigger('relanzarPronostico').timeBased().after(10 * 60 * 1000).create();
      return;
    }
    registrar_('pronostico', 'historia', 'falló', '', 'no se pudo lanzar (' + cuando + '): ' + err.message);
    avisar_('[Creador IG] No se pudo lanzar el pronóstico de ' + hoy,
            'Disparo de las ' + cuando + '.\n\nError: ' + err.message + '\n\n' +
            'Revisa: 1) GITHUB_TOKEN vigente y con permiso Actions sobre ' + REPO_PRONOSTICO +
            '; 2) el workflow activo en GitHub → Actions.\n\nPara publicar a mano: gh workflow run ' +
            WORKFLOW_PRONOSTICO + ' -R ' + REPO_PRONOSTICO + ' -f modo=normal');
  }
}

/** Disparador de un solo uso: segundo intento de un disparo que GitHub rechazó. */
function relanzarPronostico() {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'relanzarPronostico') ScriptApp.deleteTrigger(t);
  }
  const franja = PROPS.getProperty('PRON_RELANZAR');
  PROPS.deleteProperty('PRON_RELANZAR');
  if (franja) lanzarPronostico_(franja, true);
}

/** Disparador de un solo uso: busca la corrida posterior al último lanzamiento y anota el resultado.
 *  Si GitHub no la registró, relanza una vez; si falló, avisa. */
function verificarPronostico() {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'verificarPronostico') ScriptApp.deleteTrigger(t);
  }
  const hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  let ultimo = null;
  try { ultimo = JSON.parse(PROPS.getProperty('PRON_ULTIMO') || 'null'); } catch (_) {}
  const franja = (ultimo && ultimo.franja) || '';
  const desde = ultimo && ultimo.lanzado ? new Date(ultimo.lanzado).getTime() - 2 * 60 * 1000 : 0;
  try {
    const r = github_('GET', '/repos/' + REPO_PRONOSTICO + '/actions/workflows/' + WORKFLOW_PRONOSTICO +
                      '/runs?per_page=5&created=' + encodeURIComponent('>=' + hoy), null);
    const corridas = ((r.json && r.json.workflow_runs) || []).filter(c => new Date(c.created_at).getTime() >= desde);
    if (!corridas.length) {
      if (ultimo && !ultimo.reintento) { lanzarPronostico_(franja, true); return; }
      registrar_('pronostico', 'historia', 'falló', '', 'GitHub no registra la corrida de las ' + franja + ' (ni el reintento)');
      avisar_('[Creador IG] El pronóstico de las ' + franja + ' no corrió', 'Se lanzó dos veces y GitHub no muestra la corrida. Revisa Actions y el GITHUB_TOKEN.');
      return;
    }
    const ultima = corridas[0];
    if (ultima.status !== 'completed') {
      ScriptApp.newTrigger('verificarPronostico').timeBased().after(10 * 60 * 1000).create();
      return;
    }
    if (ultima.conclusion === 'success') {
      registrar_('pronostico', 'historia', 'publicado', ultima.html_url, 'corrida de las ' + franja);
    } else {
      registrar_('pronostico', 'historia', 'falló', ultima.html_url, 'corrida de las ' + franja + ' terminó en ' + ultima.conclusion);
      avisar_('[Creador IG] El pronóstico de las ' + franja + ' falló', 'La corrida terminó en "' + ultima.conclusion + '".\n' + ultima.html_url);
    }
  } catch (err) {
    registrar_('pronostico', 'historia', 'desconocido', '', 'no se pudo verificar: ' + err.message);
  }
}

// Voces de Gemini TTS disponibles para narrar. Las muestras viven en la app (docs/voces/<archivo>).
const VOZ_INICIAL = 'Aoede';
const VOCES = [
  { id: 'Aoede',  nombre: 'Aoede',  genero: 'femenina',  rasgo: 'cálida y natural (la actual)', muestra: 'vozF_Aoede.mp3' },
  { id: 'Zephyr', nombre: 'Zephyr', genero: 'femenina',  rasgo: 'clara y enérgica',             muestra: 'vozF_Zephyr.mp3' },
  { id: 'Charon', nombre: 'Charon', genero: 'masculina', rasgo: 'grave y pausada',              muestra: 'voz_Charon.mp3' },
  { id: 'Puck',   nombre: 'Puck',   genero: 'masculina', rasgo: 'joven y animada',              muestra: 'voz_Puck.mp3' },
  { id: 'Fenrir', nombre: 'Fenrir', genero: 'masculina', rasgo: 'con fuerza',                   muestra: 'voz_Fenrir.mp3' },
  { id: 'Orus',   nombre: 'Orus',   genero: 'masculina', rasgo: 'seria y firme',                muestra: 'voz_Orus.mp3' },
];

const COLUMNAS_EVENTOS = ['id', 'fecha', 'nombre', 'tipo', 'hora_inicio', 'hora_fin', 'zona', 'impacto', 'notas'];

/** Pestaña `eventos`: lo que el pronóstico no puede saber solo (FENAPO, partidos, conciertos). */
function asegurarHojaEventos_() {
  const ss = SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID'));
  let h = ss.getSheetByName('eventos');
  if (!h) {
    h = ss.insertSheet('eventos');
    h.getRange('A:Z').setNumberFormat('@');
    h.getRange(1, 1, 1, COLUMNAS_EVENTOS.length).setValues([COLUMNAS_EVENTOS]).setFontWeight('bold');
    h.setFrozenRows(1);
    h.appendRow(['ejemplo', '2027-08-14', 'FENAPO: Teatro del Pueblo', 'feria', '19:00', '01:00', 'Recinto ferial FENAPO', '2',
                 'Fila de ejemplo: bórrala. fecha AAAA-MM-DD; impacto 1 = sube un nivel, 2 = sube dos.']);
  }
  return h;
}

function asegurarHojaPublicaciones_() {
  const ss = SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID'));
  let h = ss.getSheetByName('publicaciones');
  if (!h) {
    h = ss.insertSheet('publicaciones');
    h.getRange('A:Z').setNumberFormat('@');
    h.getRange(1, 1, 1, COLUMNAS_PUBLICACIONES.length).setValues([COLUMNAS_PUBLICACIONES]).setFontWeight('bold');
    h.setFrozenRows(1);
  } else if (h.getRange(1, COLUMNAS_PUBLICACIONES.length).getValue() !== 'cuenta') {
    // Hoja anterior a las cuentas: se agrega el encabezado; las filas viejas quedan vacías (= moonna).
    h.getRange(1, COLUMNAS_PUBLICACIONES.length).setValue('cuenta').setFontWeight('bold');
  }
  return h;
}

// ============================================================
// Reel diario (13:00): idea aprobada más antigua → voz IA → video → post + historia
// ============================================================

const REEL_PLAZO_MIN = 240; // si en 4 h el video no se armó, se anota como fallo (el proyecto sigue en cola)

function proyectoDiarioDeHoy_(cta) {
  const hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  return deCuenta_(tabla_('proyectos'), cuenta_(cta)).find(p => p.origen === 'diario' && String(p.creado).slice(0, 10) === hoy) || null;
}

/** Asunto de los avisos: "[Creador IG]" para MÖÖnna (como siempre) y "[Creador IG · Comunidad Savia]" para las demás. */
function asunto_(cta, texto) {
  cta = cuenta_(cta);
  return '[Creador IG' + (cta === 'moonna' ? '' : ' · ' + CUENTAS[cta].nombre) + '] ' + texto;
}

/** Disparador diario: una vuelta por cuenta con Instagram conectado. Idempotente: si hoy ya hay un
 *  proyecto 'diario' de esa cuenta, no crea otro. El fallo de una cuenta no frena a la otra. */
function reelDiario() {
  asegurarEsquema_();
  let seguir = false;
  for (const cta of cuentasActivas_()) {
    try {
      if (lanzarReelDiario_(cta)) seguir = true;
    } catch (err) {
      registrar_('reel', 'post', 'falló', '', 'la rutina falló: ' + String(err.message || err).slice(0, 150), cta);
      avisar_(asunto_(cta, 'Falló la rutina del Reel diario'), String(err.message || err));
    }
  }
  if (seguir) ScriptApp.newTrigger('verificarReel').timeBased().after(6 * 60 * 1000).create();
}

/** Lanza el Reel del día de una cuenta. Devuelve true si quedó un proyecto al que hay que darle seguimiento. */
function lanzarReelDiario_(cta) {
  if (proyectoDiarioDeHoy_(cta)) return false;
  const aprobadas = deCuenta_(tabla_('ideas'), cta).filter(i => i.estado === 'aprobada')
    .sort((a, b) => String(a.creada).localeCompare(String(b.creada)));
  if (!aprobadas.length) {
    registrar_('reel', 'post', 'falló', '', 'no había ideas aprobadas', cta);
    registrar_('reel', 'historia', 'falló', '', 'no había ideas aprobadas', cta);
    avisar_(asunto_(cta, 'Hoy no sale Reel: no hay ideas aprobadas'),
            'La rutina de las 13:00 no encontró ideas aprobadas en ' + CUENTAS[cta].nombre + '.\n' +
            'Abre la app → ' + CUENTAS[cta].nombre + ' → Ideas → "Aprobar para el Reel diario".');
    return false;
  }
  try {
    const pr = narrarIdea_({ idea_id: aprobadas[0].id, origen: 'diario' });
    registrar_('reel', 'post', 'lanzado', pr.id, 'idea: ' + aprobadas[0].titulo, cta);
    return true;
  } catch (err) {
    registrar_('reel', 'post', 'falló', '', 'no se pudo lanzar: ' + err.message, cta);
    registrar_('reel', 'historia', 'falló', '', 'no se pudo lanzar: ' + err.message, cta);
    avisar_(asunto_(cta, 'No se pudo lanzar el Reel diario'), err.message);
    return false;
  }
}

/** Disparador de un solo uso que se reprograma: sigue el proyecto del día de cada cuenta hasta publicar
 *  post e historia. Vuelve a revisar en el plazo más corto que pida alguna cuenta. */
function verificarReel() {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'verificarReel') ScriptApp.deleteTrigger(t);
  }
  let espera = 0;
  for (const cta of cuentasActivas_()) {
    let min = 0;
    try { min = seguirReel_(cta); } catch (err) {
      // Un error aquí no debe frenar a la otra cuenta ni quedar mudo: se anota y se reintenta en 5 min.
      registrar_('reel', 'post', 'desconocido', '', 'no se pudo verificar: ' + String(err.message || err).slice(0, 150), cta);
      min = 5;
    }
    if (min && (!espera || min < espera)) espera = min;
  }
  if (espera) ScriptApp.newTrigger('verificarReel').timeBased().after(espera * 60 * 1000).create();
}

/** Avanza el Reel del día de una cuenta. Devuelve en cuántos minutos hay que volver a revisar (0 = ya terminó).
 *  Cuando una cuenta termina en fallo se marca como cerrada por hoy: como la otra cuenta puede seguir
 *  pidiendo revisiones, sin esa marca el mismo aviso se repetiría en cada vuelta. */
function seguirReel_(cta) {
  const hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const llave = 'REEL_CERRADO' + CUENTAS[cta].sufijo;
  if (PROPS.getProperty(llave) === hoy) return 0;
  const cerrar = () => { PROPS.setProperty(llave, hoy); return 0; };
  const pr = proyectoDiarioDeHoy_(cta);
  if (!pr) return 0;
  const creado = Utilities.parseDate(String(pr.creado).replace(' ', 'T').slice(0, 19), TZ, "yyyy-MM-dd'T'HH:mm:ss");
  const minutos = (Date.now() - creado.getTime()) / 60000;
  const intentos = Number(pr.intentos) || 0;

  switch (pr.estado) {
    case 'por_editar': case 'editando':
      if (minutos > REEL_PLAZO_MIN) {
        registrar_('reel', 'post', 'falló', pr.id, 'el video no se armó en ' + REEL_PLAZO_MIN + ' min (sigue en cola; puedes publicarlo a mano)', cta);
        registrar_('reel', 'historia', 'falló', pr.id, 'sin video', cta);
        avisar_(asunto_(cta, 'El Reel de hoy no se armó a tiempo'),
                'Proyecto ' + pr.id + ' (' + pr.titulo + ') sigue en "' + pr.estado + '". ' +
                'Causa típica: cuota diaria de voz de Gemini agotada (429). Cuando termine, publícalo desde la app.');
        return cerrar();
      }
      return 5;
    case 'error_video':
      if (intentos < 1) { // un reintento automático
        actualizar_('proyectos', pr.id, { estado: 'por_editar', error: '', intentos: String(intentos + 1) });
        avisarEditorNube_();
        return 8;
      }
      registrar_('reel', 'post', 'falló', pr.id, 'el video falló dos veces: ' + String(pr.error).slice(0, 150), cta);
      registrar_('reel', 'historia', 'falló', pr.id, 'sin video', cta);
      avisar_(asunto_(cta, 'El Reel de hoy falló al armarse'), 'Proyecto ' + pr.id + '\n' + pr.error);
      return cerrar();
    case 'listo':
      try { pedirPublicacion_(pr.id); } catch (err) {
        registrar_('reel', 'post', 'falló', pr.id, 'no se pudo enviar a Instagram: ' + err.message, cta);
        registrar_('reel', 'historia', 'falló', pr.id, 'sin post', cta);
        avisar_(asunto_(cta, 'No se pudo publicar el Reel de hoy'), err.message);
        return cerrar();
      }
      return 4;
    case 'publicando':
      return 3;
    case 'error_publicar':
      if (intentos < 2) {
        actualizar_('proyectos', pr.id, { intentos: String(intentos + 1) });
        try { pedirPublicacion_(pr.id); return 4; } catch (_) {}
      }
      // procesarPublicaciones ya dejó la línea 'falló' del post; aquí solo la de la historia y el aviso.
      registrar_('reel', 'historia', 'falló', pr.id, 'sin post', cta);
      avisar_(asunto_(cta, 'Instagram rechazó el Reel de hoy'), 'Proyecto ' + pr.id + '\n' + pr.error);
      return cerrar();
    case 'publicado':
      if (pr.historia === 'publicada' || pr.historia === 'error') return cerrar();
      if (!pr.historia) {
        try { pedirHistoria_(pr.id); } catch (err) {
          actualizar_('proyectos', pr.id, { historia: 'error' });
          registrar_('reel', 'historia', 'falló', pr.id, 'no se pudo enviar: ' + err.message, cta);
          return cerrar();
        }
      }
      return 3;
    default:
      return 0;
  }
}

/** 20:00: si una cuenta activa no tiene ideas aprobadas para mañana, un solo correo por cuenta. */
function avisarSinAprobadas() {
  for (const cta of cuentasActivas_()) {
    const n = deCuenta_(tabla_('ideas'), cta).filter(i => i.estado === 'aprobada').length;
    if (n > 0) continue;
    avisar_(asunto_(cta, 'Mañana no habrá Reel: aprueba una idea'),
            'La cola de ideas aprobadas de ' + CUENTAS[cta].nombre + ' está vacía. Abre la app → ' + CUENTAS[cta].nombre +
            ' → Ideas → "Aprobar para el Reel diario" (o "Dame ideas" y aprueba una).');
  }
}

/** Crea el contenedor de historia (STORIES) con el mismo video. No admite caption. */
function pedirHistoria_(id) {
  const pr = fila_('proyectos', id);
  if (!pr) throw new Error('Grabación no encontrada');
  const cred = ig_(pr.cuenta);
  if (!cred.token) throw new Error(sinInstagram_(pr.cuenta));
  if (!pr.video_id) throw new Error('Este proyecto no tiene video');
  if (pr.estado !== 'publicado') throw new Error('Primero publícalo como post');
  if (pr.historia === 'publicando' || pr.historia === 'publicada') throw new Error('La historia ya está ' + pr.historia);
  asegurarColumnas_();
  const ig = cred.id, token = cred.token;
  const base = { media_type: 'STORIES', access_token: token };
  const contenedor = pr.media_tipo === 'imagen'
    ? graph_('POST', '/' + ig + '/media', Object.assign({ image_url: 'https://drive.google.com/uc?export=download&id=' + pr.video_id }, base)).id
    : contenedorVideo_(pr.video_id, base, ig);
  actualizar_('proyectos', id, { historia: 'publicando', ig_historia_container: contenedor });
  ScriptApp.newTrigger('procesarPublicaciones').timeBased().after(45 * 1000).create();
  return { ok: true, contenedor: contenedor };
}

/** Una fila por intento de publicación. Si un día no hay fila, ese día no se intentó. */
function registrar_(proyecto, tipo, resultado, referencia, motivo, cta) {
  const h = asegurarHojaPublicaciones_();
  const ahora = new Date();
  h.appendRow([Utilities.formatDate(ahora, TZ, 'yyyy-MM-dd'), Utilities.formatDate(ahora, TZ, 'HH:mm'),
               proyecto, tipo, resultado, referencia || '', motivo || '', cuenta_(cta)]);
}

function github_(metodo, ruta, cuerpo) {
  const token = PROPS.getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('Falta GITHUB_TOKEN en Propiedades del script');
  const opciones = {
    method: metodo.toLowerCase(), muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
  };
  if (cuerpo) { opciones.contentType = 'application/json'; opciones.payload = JSON.stringify(cuerpo); }
  const r = UrlFetchApp.fetch('https://api.github.com' + ruta, opciones);
  const texto = r.getContentText() || '';
  let json = null;
  try { json = texto ? JSON.parse(texto) : null; } catch (_) {}
  if (r.getResponseCode() >= 400) throw new Error('GitHub ' + r.getResponseCode() + ' en ' + ruta + ': ' + ((json && json.message) || texto.slice(0, 200)));
  return { codigo: r.getResponseCode(), texto: texto, json: json };
}

function correoAvisos_() {
  return PROPS.getProperty('CORREO_AVISOS') || Session.getEffectiveUser().getEmail();
}

function avisar_(asunto, cuerpo) {
  try { MailApp.sendEmail(correoAvisos_(), asunto, cuerpo); } catch (_) {}
}

// ============================================================
// Editor en la nube (GitHub Actions)
// ============================================================

/** Dispara el workflow del repo privado para que arme el video de inmediato
 *  (sin esto, el workflow revisa la cola cada 15 min). Requiere GITHUB_TOKEN y GITHUB_REPO
 *  en Propiedades del script; si faltan, no pasa nada. */
function avisarEditorNube_() {
  const token = PROPS.getProperty('GITHUB_TOKEN'), repo = PROPS.getProperty('GITHUB_REPO');
  if (!token || !repo) return;
  try {
    UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/dispatches', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
      payload: JSON.stringify({ event_type: 'render' }),
    });
  } catch (_) { /* el cron de 15 min lo recoge de todos modos */ }
}

// ============================================================
// Instagram (API oficial de Meta)
// ============================================================

/**
 * Se corre UNA vez desde el editor. Pega el token de corta duración que te da el
 * Explorador de la API Graph (con permisos instagram_basic, instagram_content_publish,
 * pages_show_list, pages_read_engagement, business_management) y guarda lo necesario.
 * Antes, en Propiedades del script: META_APP_ID y META_APP_SECRET.
 */
function sinInstagram_(cta) {
  cta = cuenta_(cta);
  return cta === 'moonna' ? 'Instagram no está conectado todavía (función conectarInstagram).'
    : 'La cuenta de Instagram de ' + CUENTAS[cta].nombre + ' todavía no está conectada. En la app: ' +
      CUENTAS[cta].nombre + ' → Reel diario muestra los pasos.';
}

/**
 * Conecta el Instagram de Comunidad Savia. Se corre UNA vez desde el editor, sin argumentos:
 *   1. En Propiedades del script crea META_TOKEN_CORTO con el token del Explorador de la API Graph
 *      (mismos permisos que conectarInstagram; al generarlo marca también la página nueva).
 *   2. Ejecuta esta función. Guarda las credenciales con sufijo _SAVIA y borra META_TOKEN_CORTO.
 * Elige la página de Facebook cuyo Instagram NO es el de MÖÖnna. Si hay más de una candidata, crea la
 * propiedad IG_ELEGIR_SAVIA con el usuario exacto (sin @) y vuelve a ejecutar.
 */
function conectarInstagramSavia() {
  const tokenCorto = String(PROPS.getProperty('META_TOKEN_CORTO') || '').trim();
  if (!tokenCorto) throw new Error('Falta META_TOKEN_CORTO en Propiedades del script (pégalo ahí, no en el código).');
  const appId = PROPS.getProperty('META_APP_ID'), secreto = PROPS.getProperty('META_APP_SECRET');
  if (!appId || !secreto) throw new Error('Faltan META_APP_ID y META_APP_SECRET en Propiedades del script');

  const largo = graph_('GET', '/oauth/access_token', {
    grant_type: 'fb_exchange_token', client_id: appId, client_secret: secreto, fb_exchange_token: tokenCorto,
  }).access_token;
  const paginas = graph_('GET', '/me/accounts', {
    fields: 'id,name,access_token,instagram_business_account{id,username}', access_token: largo,
  }).data || [];

  const deMoonna = PROPS.getProperty('IG_USER_ID') || '';
  const elegir = String(PROPS.getProperty('IG_ELEGIR_SAVIA') || '').replace(/^@/, '').toLowerCase().trim();
  let candidatas = paginas.filter(p => p.instagram_business_account && p.instagram_business_account.id !== deMoonna);
  if (elegir) candidatas = candidatas.filter(p => String(p.instagram_business_account.username).toLowerCase() === elegir);
  if (!candidatas.length) {
    throw new Error('No encontré una página de Facebook con un Instagram profesional distinto al de MÖÖnna' +
      (elegir ? ' llamado @' + elegir : '') + '. Revisa que la cuenta nueva sea profesional, que esté vinculada a su página ' +
      'y que al generar el token hayas marcado esa página.');
  }
  if (candidatas.length > 1) {
    throw new Error('Hay varias cuentas posibles: ' + candidatas.map(p => '@' + p.instagram_business_account.username).join(', ') +
      '. Crea la propiedad IG_ELEGIR_SAVIA con el usuario correcto y vuelve a ejecutar.');
  }
  const pag = candidatas[0];
  PROPS.setProperties({
    IG_USER_ID_SAVIA: pag.instagram_business_account.id,
    IG_USERNAME_SAVIA: pag.instagram_business_account.username,
    IG_TOKEN_SAVIA: pag.access_token, // token de página de larga duración: no caduca
  });
  PROPS.deleteProperty('META_TOKEN_CORTO');
  Logger.log('Comunidad Savia conectada: @' + pag.instagram_business_account.username + ' (página "' + pag.name + '"). ' +
             'Desde mañana a las 13:00 corre su Reel diario si hay ideas aprobadas.');
}

function conectarInstagram(tokenCorto) {
  if (!tokenCorto) throw new Error('Pasa el token: conectarInstagram("EAAB...")');
  const appId = PROPS.getProperty('META_APP_ID'), secreto = PROPS.getProperty('META_APP_SECRET');
  if (!appId || !secreto) throw new Error('Faltan META_APP_ID y META_APP_SECRET en Propiedades del script');

  const largo = graph_('GET', '/oauth/access_token', {
    grant_type: 'fb_exchange_token', client_id: appId, client_secret: secreto, fb_exchange_token: tokenCorto,
  }).access_token;

  const paginas = graph_('GET', '/me/accounts', {
    fields: 'id,name,access_token,instagram_business_account{id,username}', access_token: largo,
  }).data || [];
  const pag = paginas.find(p => p.instagram_business_account);
  if (!pag) throw new Error('Ninguna de tus páginas de Facebook tiene una cuenta de Instagram profesional vinculada.');

  PROPS.setProperties({
    IG_USER_ID: pag.instagram_business_account.id,
    IG_USERNAME: pag.instagram_business_account.username,
    IG_TOKEN: pag.access_token, // token de página de larga duración: no caduca
  });
  Logger.log('Instagram conectado: @' + pag.instagram_business_account.username + ' (página "' + pag.name + '")');
}

/** Contenedor de video en Instagram: subida directa (resumable) y, si falla, descarga desde Drive. */
function contenedorVideo_(fileId, base, ig) {
  const token = base.access_token; // la cuenta de Instagram la decide quien llama (ig_ de la cuenta del proyecto)
  try {
    const c = graph_('POST', '/' + ig + '/media', Object.assign({ upload_type: 'resumable' }, base));
    const bytes = DriveApp.getFileById(fileId).getBlob().getBytes();
    const r = UrlFetchApp.fetch(c.uri, {
      method: 'post', contentType: 'application/octet-stream', payload: bytes, muteHttpExceptions: true,
      headers: { Authorization: 'OAuth ' + token, offset: '0', file_size: String(bytes.length) },
    });
    const d = JSON.parse(r.getContentText() || '{}');
    if (r.getResponseCode() !== 200 || !d.success) throw new Error('subida: ' + r.getContentText().slice(0, 200));
    return c.id;
  } catch (e1) {
    const url = 'https://drive.google.com/uc?export=download&id=' + fileId;
    return graph_('POST', '/' + ig + '/media', Object.assign({ video_url: url }, base)).id;
  }
}

/** Instagram solo acepta JPEG: cualquier otra imagen (PNG, HEIC, WebP) se convierte con la
 *  miniatura grande que Drive genera de cada archivo. */
function aJpeg_(archivo) {
  if (archivo.getMimeType() === 'image/jpeg') return archivo;
  const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + archivo.getId() + '?fields=thumbnailLink',
                              { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  const enlace = (JSON.parse(r.getContentText() || '{}').thumbnailLink || '').replace(/=s\d+$/, '=s1920');
  if (!enlace) throw new Error('No pude convertir la imagen a JPEG; súbela como JPG');
  const jpg = UrlFetchApp.fetch(enlace, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }).getBlob()
    .setName(archivo.getName().replace(/\.[^.]+$/, '') + '.jpg').setContentType('image/jpeg');
  const nuevo = subcarpeta_('manual').createFile(jpg);
  nuevo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  archivo.setTrashed(true);
  return nuevo;
}

/**
 * "Publicar ahora": foto o video del teléfono, sin editor.
 * b = { nombre, mime, base64, tipo: 'post' | 'reel' | 'historia', caption }
 * Foto + post → IMAGE; video + post/reel → REELS; historia → STORIES (sin texto).
 */
function publicarManual_(b) {
  const cta = cuenta_(b.cuenta), cred = ig_(cta);
  if (!cred.token) throw new Error(sinInstagram_(cta));
  if (!b.base64 || b.base64.length < 1000) throw new Error('El archivo está vacío');
  const tipo = String(b.tipo || '');
  if (!['post', 'reel', 'historia'].includes(tipo)) throw new Error('Tipo inválido');
  const mime = String(b.mime || '');
  const esImagen = mime.startsWith('image/'), esVideo = mime.startsWith('video/');
  if (!esImagen && !esVideo) throw new Error('Solo fotos o videos');
  if (esImagen && tipo === 'reel') throw new Error('Un Reel necesita video; una foto va como post');
  asegurarColumnas_();

  const id = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().slice(0, 4);
  const nombre = String(b.nombre || (esImagen ? 'foto.jpg' : 'video.mp4')).replace(/[^\w.\-]+/g, '_');
  let archivo = subcarpeta_('manual').createFile(Utilities.newBlob(Utilities.base64Decode(b.base64), mime, id + '-' + nombre));
  archivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  if (esImagen) archivo = aJpeg_(archivo);

  const caption = String(b.caption || '').slice(0, 2200);
  const titulo = (caption.split('\n')[0] || nombre).slice(0, 60) || 'Publicación manual';
  const token = cred.token, ig = cred.id;
  const urlDrive = 'https://drive.google.com/uc?export=download&id=' + archivo.getId();
  const proyecto = {
    id: id, creado: ahora_(), idea_id: '', titulo: titulo, estilo: 'propio', guion: '', archivo_id: '', mime: mime,
    nombre_archivo: nombre, duracion: '', texto: '', error: '', video_id: archivo.getId(), caption: caption,
    visuales: '', gancho: '', ig_container: '', ig_media_id: '', permalink: '', publicado_en: '', narrar: '', voz: '',
    origen: 'manual', intentos: '0', historia: '', ig_historia_container: '', ig_historia_id: '',
    media_tipo: esImagen ? 'imagen' : 'video', cuenta: cta,
  };

  if (tipo === 'historia') {
    const base = { media_type: 'STORIES', access_token: token };
    proyecto.ig_historia_container = esImagen
      ? graph_('POST', '/' + ig + '/media', Object.assign({ image_url: urlDrive }, base)).id
      : contenedorVideo_(archivo.getId(), base, ig);
    proyecto.estado = 'solo_historia'; proyecto.historia = 'publicando';
  } else {
    proyecto.ig_container = esImagen
      ? graph_('POST', '/' + ig + '/media', { image_url: urlDrive, caption: caption, access_token: token }).id
      : contenedorVideo_(archivo.getId(), { media_type: 'REELS', caption: caption, share_to_feed: 'true', access_token: token }, ig);
    proyecto.estado = 'publicando';
  }
  agregar_('proyectos', proyecto);
  ScriptApp.newTrigger('procesarPublicaciones').timeBased().after(30 * 1000).create();
  return { ok: true, id: id };
}

function pedirPublicacion_(id) {
  const pr = fila_('proyectos', id);
  if (!pr) throw new Error('Grabación no encontrada');
  const cred = ig_(pr.cuenta);
  if (!cred.token) throw new Error(sinInstagram_(pr.cuenta));
  if (!pr.video_id) throw new Error('Este proyecto no tiene video');
  if (!['listo', 'error_publicar'].includes(pr.estado)) throw new Error('El video no está listo para publicar');
  asegurarColumnas_();

  const ig = cred.id, token = cred.token;
  const base = { media_type: 'REELS', caption: pr.caption || '', share_to_feed: 'true', access_token: token };
  const contenedor = contenedorVideo_(pr.video_id, base, ig);

  actualizar_('proyectos', id, { estado: 'publicando', ig_container: contenedor, error: '' });
  ScriptApp.newTrigger('procesarPublicaciones').timeBased().after(45 * 1000).create();
  return { ok: true, contenedor: contenedor };
}

/** Disparador: espera a que Meta procese el video y lo publica. Se reprograma si aún no termina. */
function procesarPublicaciones() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    for (const t of ScriptApp.getProjectTriggers()) {
      if (t.getHandlerFunction() === 'procesarPublicaciones') ScriptApp.deleteTrigger(t);
    }
    let quedan = false;
    // Cada proyecto se publica con las credenciales de SU cuenta y se anota en el historial de esa cuenta.
    const registrar = (pr, tipo, resultado, referencia, motivo) =>
      registrar_(pr.origen === 'manual' ? 'manual' : 'reel', tipo, resultado, referencia, motivo, pr.cuenta);
    for (const pr of tabla_('proyectos')) {
      if (pr.estado !== 'publicando' || !pr.ig_container) continue;
      const ig = ig_(pr.cuenta).id, token = ig_(pr.cuenta).token;
      try {
        const st = graph_('GET', '/' + pr.ig_container, { fields: 'status_code,status', access_token: token });
        if (st.status_code === 'FINISHED') {
          const pub = graph_('POST', '/' + ig + '/media_publish', { creation_id: pr.ig_container, access_token: token });
          let permalink = '';
          try { permalink = graph_('GET', '/' + pub.id, { fields: 'permalink', access_token: token }).permalink || ''; } catch (_) {}
          actualizar_('proyectos', pr.id, { estado: 'publicado', ig_media_id: pub.id, permalink: permalink, publicado_en: ahora_(), error: '' });
          registrar(pr, 'post', 'publicado', permalink || pub.id, pr.titulo);
        } else if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') {
          actualizar_('proyectos', pr.id, { estado: 'error_publicar', error: 'Meta rechazó el video: ' + (st.status || st.status_code) });
          registrar(pr, 'post', 'falló', pr.id, 'Meta rechazó el archivo: ' + (st.status || st.status_code));
        } else {
          quedan = true; // IN_PROGRESS
        }
      } catch (err) {
        actualizar_('proyectos', pr.id, { estado: 'error_publicar', error: String(err.message || err).slice(0, 300) });
        registrar(pr, 'post', 'falló', pr.id, String(err.message || err).slice(0, 200));
      }
    }
    // Historias (mismo video, contenedor STORIES)
    for (const pr of tabla_('proyectos')) {
      if (pr.historia !== 'publicando' || !pr.ig_historia_container) continue;
      const ig = ig_(pr.cuenta).id, token = ig_(pr.cuenta).token;
      try {
        const st = graph_('GET', '/' + pr.ig_historia_container, { fields: 'status_code,status', access_token: token });
        if (st.status_code === 'FINISHED') {
          const pub = graph_('POST', '/' + ig + '/media_publish', { creation_id: pr.ig_historia_container, access_token: token });
          actualizar_('proyectos', pr.id, { historia: 'publicada', ig_historia_id: pub.id });
          registrar(pr, 'historia', 'publicado', pub.id, pr.titulo);
        } else if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') {
          actualizar_('proyectos', pr.id, { historia: 'error' });
          registrar(pr, 'historia', 'falló', pr.id, 'Meta rechazó la historia: ' + (st.status || st.status_code));
        } else {
          quedan = true;
        }
      } catch (err) {
        actualizar_('proyectos', pr.id, { historia: 'error' });
        registrar(pr, 'historia', 'falló', pr.id, String(err.message || err).slice(0, 200));
      }
    }
    if (quedan) ScriptApp.newTrigger('procesarPublicaciones').timeBased().after(60 * 1000).create();
  } finally {
    lock.releaseLock();
  }
}

function graph_(metodo, ruta, params) {
  const opciones = { method: metodo.toLowerCase(), muteHttpExceptions: true };
  let url = GRAPH + ruta;
  if (metodo === 'GET') {
    url += '?' + Object.entries(params).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  } else {
    opciones.payload = params;
  }
  const r = UrlFetchApp.fetch(url, opciones);
  const d = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() >= 400 || d.error) {
    const e = d.error || {};
    throw new Error('Meta: ' + (e.error_user_msg || e.message || r.getContentText().slice(0, 200)));
  }
  return d;
}

/** Agrega a la hoja las columnas que se hayan definido después de instalar. */
function asegurarColumnas_() {
  for (const [nombre, cols] of Object.entries(COLUMNAS)) {
    const h = hoja_(nombre);
    const actuales = h.getRange(1, 1, 1, Math.max(1, h.getLastColumn())).getValues()[0].filter(String);
    const faltan = cols.filter(c => !actuales.includes(c));
    if (faltan.length) {
      h.getRange(1, actuales.length + 1, 1, faltan.length).setValues([faltan]).setFontWeight('bold');
    }
  }
}

function mimeGemini_(mime) {
  const mapa = { 'audio/x-m4a': 'audio/mp4', 'audio/m4a': 'audio/mp4', 'audio/mpeg': 'audio/mp3', 'audio/x-wav': 'audio/wav' };
  return mapa[mime] || mime;
}

function duracionWav_(bytes) {
  // WAV PCM 16-bit mono a 16 kHz (así lo manda la app): (bytes - cabecera) / (16000 * 2)
  return Math.round((bytes.length - 44) / 32000);
}

// ============================================================
// Gemini
// ============================================================

/** preguntarIA_(sistema, mensaje) para texto, o preguntarIA_(null, null, partes) para multimodal. */
/** Lee la clave tolerando que se haya pegado con "GEMINI_API_KEY=", comillas o espacios. */
function claveGemini_() {
  let k = String(PROPS.getProperty('GEMINI_API_KEY') || '').trim();
  k = k.replace(/^GEMINI_API_KEY\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim();
  return k.split(/\s+/)[0]; // si se pegaron más líneas (p. ej. MODELO_GEMINI=...), solo la clave

}

/**
 * Sugerencia de texto y hashtags para "Publicar ahora". La IA ve la descripción que escribe el dueño
 * y, si viene, una imagen (la foto, o un cuadro del video). Devuelve {caption, hashtags[]} para que
 * él lo edite; nunca publica sola.
 */
function sugerirCaption_(b) {
  const descripcion = String(b.descripcion || '').trim().slice(0, 500);
  const tipo = String(b.tipo || 'post');
  const conImagen = !!b.imagen; // "Crear imagen": además del texto, propone el contenido de la tarjeta
  if (!descripcion && !b.base64) throw new Error(conImagen ? 'Escribe de qué trata la publicación.' : 'Escribe de qué trata, o elige primero la foto o el video.');
  const sistema = 'Eres quien lleva la cuenta de Instagram de la marca descrita abajo (el fundador, en primera persona). ' +
    'Escribes el texto de una publicación (' + (tipo === 'reel' ? 'Reel' : 'post') + ') en español de México, ' +
    'a partir de lo que el dueño describe y de la imagen si la hay. Reglas: 2 a 4 líneas cortas, español neutro y claro ' +
    '(se tutea; sin modismos ni jerga coloquial como chamba, la neta, güey, compa, chido, changarro, lana, bronca), ' +
    'sin groserías, sin frases de anuncio ni de gurú, sin inventar datos ni clientes; si la imagen muestra algo concreto, ' +
    'nómbralo. Cierra con una pregunta real para comentarios o una invitación amable (guardar, seguir). ' +
    'NUNCA "manda la palabra X" ni "escribe X por DM". Propón también de 8 a 12 hashtags, cada uno con su tipo: ' +
    CUENTAS[cuenta_(b.cuenta)].hashtags +
    'En minúsculas, sin acentos, sin el símbolo # y sin espacios; nada genérico tipo love o follow. ' +
    (conImagen
      ? 'Además propón el contenido de UNA imagen tipo tarjeta que acompaña la publicación (la app la dibuja con la identidad ' +
        'de la marca; tú solo das el texto): "plantilla" es "frase" (una idea en una oración), "lista" (título y 3 a 5 puntos) ' +
        'o "dato" (una cifra grande con su explicación; SOLO si la descripción del dueño trae esa cifra, nunca inventada). ' +
        '"etiqueta" (opcional, máx. 4 palabras: la serie o el tema), "titular" (máx. 12 palabras, sin punto final), ' +
        '"apoyo" (opcional, máx. 18 palabras), "cifra" (solo en dato, tal como la escribió el dueño), "puntos" (solo en lista, ' +
        'máx. 8 palabras cada uno) y "busqueda" (2 o 3 palabras EN INGLÉS para buscar una foto de fondo que ilustre el tema). ' +
        'La imagen no repite el caption: es el mensaje en corto. ' +
        'Responde SOLO con JSON: {"caption": "...", "hashtags": [{"tag": "...", "tipo": "amplio|tema|local|marca"}, ...], ' +
        '"imagen": {"plantilla": "...", "etiqueta": "...", "titular": "...", "apoyo": "...", "cifra": "...", "puntos": ["..."], "busqueda": "..."}}'
      : 'Responde SOLO con JSON: {"caption": "...", "hashtags": [{"tag": "...", "tipo": "amplio|tema|local|marca"}, ...]}') +
    '\n\n=== MARCA ===\n' + marca_(b.cuenta) + CUENTAS[cuenta_(b.cuenta)].reglas;
  const partes = [{ text: 'Descripción del dueño: ' + (descripcion || '(sin descripción; guíate por la imagen)') }];
  if (b.base64 && String(b.mime || '').startsWith('image/')) {
    if (String(b.base64).length > 4 * 1024 * 1024) throw new Error('La imagen es muy grande para analizarla; escribe la descripción.');
    partes.push({ inlineData: { mimeType: String(b.mime), data: String(b.base64) } });
  }
  const texto = preguntarIA_(sistema, '', partes);
  const ini = texto.indexOf('{'), fin = texto.lastIndexOf('}');
  let d = JSON.parse(texto.slice(ini, fin + 1));
  const im0 = d.imagen || {};
  const m = modismos_([d.caption, im0.titular, im0.apoyo, (im0.puntos || []).join(' ')].join(' '));
  if (m.length) d = reescribirNeutro_(sistema, d, m) || d;
  const tipos = ['amplio', 'tema', 'local', 'marca'];
  const hashtags = (Array.isArray(d.hashtags) ? d.hashtags : []).map(h => {
    const tag = String(h && h.tag !== undefined ? h.tag : h).replace(/^#/, '').replace(/\s+/g, '').toLowerCase().trim();
    return { tag: tag, tipo: tipos.includes(h && h.tipo) ? h.tipo : 'tema' };
  }).filter(h => h.tag).slice(0, 12);
  const salida = { caption: String(d.caption || '').trim(), hashtags: hashtags };
  if (conImagen) salida.imagen = validarTarjeta_(d.imagen, descripcion);
  return salida;
}

/**
 * Validación determinista del contenido de la tarjeta que propone la IA: plantilla de la lista blanca,
 * largos acotados y, sobre todo, la cifra de "dato" tiene que estar escrita en la descripción del dueño;
 * si no está, la tarjeta baja a "frase" (nunca se publica un número que la IA inventó).
 */
function validarTarjeta_(im, descripcion) {
  im = im && typeof im === 'object' ? im : {};
  const txt = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const t = {
    plantilla: ['frase', 'lista', 'dato'].includes(im.plantilla) ? im.plantilla : 'frase',
    etiqueta: txt(im.etiqueta, 40), titular: txt(im.titular, 110).replace(/\.$/, ''), apoyo: txt(im.apoyo, 160),
    cifra: txt(im.cifra, 14), puntos: (Array.isArray(im.puntos) ? im.puntos : []).map(x => txt(x, 70)).filter(Boolean).slice(0, 5),
    busqueda: txt(im.busqueda, 40).replace(/[^A-Za-z ]/g, ''),
  };
  if (t.plantilla === 'dato') {
    const digitos = t.cifra.replace(/[^0-9]/g, '');
    if (!digitos || !String(descripcion).replace(/[^0-9]/g, '').includes(digitos)) { t.plantilla = 'frase'; t.cifra = ''; }
  } else t.cifra = '';
  if (t.plantilla === 'lista' && t.puntos.length < 2) t.plantilla = 'frase';
  if (t.plantilla !== 'lista') t.puntos = [];
  if (!t.titular) t.titular = txt(descripcion, 90);
  return t;
}

// ---------- Fotos de fondo para "Crear imagen" (Pixabay, la misma fuente que usa el editor de video) ----------
// La llave va en Propiedades del script (PIXABAY_API_KEY). El teléfono nunca manda una dirección: manda
// palabras o el id de una foto, y aquí se arma la consulta; así no se puede usar el backend para traer
// cualquier URL.
function pixabay_(params) {
  const k = PROPS.getProperty('PIXABAY_API_KEY');
  if (!k) throw new Error('Falta PIXABAY_API_KEY en Propiedades del script para buscar fotos.');
  const q = Object.entries(Object.assign({ key: k, image_type: 'photo', safesearch: 'true' }, params))
    .map(([a, v]) => a + '=' + encodeURIComponent(v)).join('&');
  const r = UrlFetchApp.fetch('https://pixabay.com/api/?' + q, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Pixabay respondió ' + r.getResponseCode() + '. Intenta en un minuto.');
  return JSON.parse(r.getContentText() || '{}').hits || [];
}

function fotosBuscar_(b) {
  const q = String(b.q || '').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (q.length < 2) throw new Error('Escribe qué foto buscar (2 o 3 palabras).');
  const vertical = b.formato !== 'cuadrado';
  const fotos = pixabay_({ q: q, lang: /[áéíóúñ]/i.test(q) ? 'es' : 'en', orientation: vertical ? 'vertical' : 'horizontal', per_page: 12 })
    .map(h => ({ id: String(h.id), mini: h.previewURL, ancho: h.imageWidth, alto: h.imageHeight }));
  return { fotos: fotos };
}

function fotoTraer_(b) {
  const id = String(b.id || '');
  if (!/^\d{1,12}$/.test(id)) throw new Error('Foto inválida');
  const h = pixabay_({ id: id })[0];
  if (!h || !/^https:\/\/pixabay\.com\/get\//.test(String(h.largeImageURL || ''))) throw new Error('No se encontró esa foto');
  const r = UrlFetchApp.fetch(h.largeImageURL, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('No se pudo descargar la foto');
  const blob = r.getBlob();
  if (blob.getBytes().length > 6 * 1024 * 1024) throw new Error('La foto es demasiado grande');
  return { mime: blob.getContentType() || 'image/jpeg', base64: Utilities.base64Encode(blob.getBytes()) };
}

function preguntarIA_(sistema, mensaje, partes) {
  const clave = claveGemini_();
  if (!clave) throw new Error('Falta GEMINI_API_KEY en Propiedades del script');

  const cuerpo = {
    contents: [{ role: 'user', parts: partes || [{ text: mensaje }] }],
    generationConfig: { responseMimeType: 'application/json' },
  };
  if (sistema) cuerpo.systemInstruction = { parts: [{ text: sistema }] };
  const payload = JSON.stringify(cuerpo);

  let ultimo = null;
  for (let n = 0; n < MODELOS.length; n++) {
    const r = UrlFetchApp.fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' + MODELOS[n] + ':generateContent',
      { method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': clave }, payload: payload, muteHttpExceptions: true }
    );
    const code = r.getResponseCode();
    if (code === 200) {
      const d = JSON.parse(r.getContentText());
      return d.candidates[0].content.parts.map(p => p.text || '').join('');
    }
    ultimo = code + ': ' + r.getContentText().slice(0, 300);
    if (![429, 500, 503].includes(code)) break;
    Utilities.sleep(2000 * (n + 1));
  }
  if (/^(429|503)/.test(ultimo)) throw new Error('Gemini está saturado en este momento. Intenta en un minuto.');
  throw new Error('Gemini respondió ' + ultimo);
}

// ============================================================
// Sheets como base de datos
// ============================================================

function hoja_(nombre) {
  return SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID')).getSheetByName(nombre);
}

function tabla_(nombre) {
  const v = hoja_(nombre).getDataRange().getValues();
  const cab = v[0];
  return v.slice(1).filter(r => r[0] !== '').map(r => {
    const o = {};
    cab.forEach((c, i) => { o[c] = r[i] instanceof Date ? Utilities.formatDate(r[i], TZ, "yyyy-MM-dd'T'HH:mm:ss") : r[i]; });
    return o;
  });
}

function fila_(nombre, id) {
  return tabla_(nombre).find(r => String(r.id) === String(id)) || null;
}

function agregar_(nombre, obj) {
  const h = hoja_(nombre);
  const cab = h.getRange(1, 1, 1, h.getLastColumn()).getValues()[0];
  h.appendRow(cab.map(c => (obj[c] === undefined || obj[c] === null) ? '' : obj[c]));
}

function actualizar_(nombre, id, cambios) {
  const h = hoja_(nombre);
  const v = h.getDataRange().getValues();
  const cab = v[0];
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) === String(id)) {
      for (const [k, val] of Object.entries(cambios)) {
        const c = cab.indexOf(k);
        if (c >= 0) h.getRange(i + 1, c + 1).setValue(val);
      }
      return true;
    }
  }
  return false;
}

function borrar_(nombre, id) {
  const h = hoja_(nombre);
  const v = h.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) === String(id)) { h.deleteRow(i + 1); return true; }
  }
  return false;
}

function subcarpeta_(nombre) {
  const raiz = DriveApp.getFolderById(PROPS.getProperty('FOLDER_ID'));
  const it = raiz.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : raiz.createFolder(nombre);
}

function ahora_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss");
}
