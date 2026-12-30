# Resumen Run

Convierte tu año corriendo en un video vertical animado (1080×1920, 30 fps, 25 s, MP4) con tus **rutas GPS reales**. Es una página web estática: no hay servidor ni cuentas, y tus archivos nunca salen de tu navegador.

## Qué acepta

| Fuente | Archivo |
| --- | --- |
| Samsung Health | El zip de «Descargar datos personales», tal cual (aunque pese cientos de MB) |
| Strava | El zip de exportación de la cuenta (`activities.csv` + carpeta `activities/`) |
| Garmin y otros | Archivos sueltos `.gpx`, `.tcx`, `.fit` (también `.gz`) |

Puedes subir varias fuentes a la vez. Si la misma carrera está en Samsung Health y en Strava se cuenta una sola vez (misma hora de inicio ±10 min y distancia similar).

## Qué genera

1. **0–2 s** · la ciudad a oscuras se enciende.
2. **2–16 s** · recorrido de enero a diciembre: cada carrera se dibuja como un trazo de luz ámbar; contador de km, mes, línea de progreso hacia la meta, carreras, horas y desnivel.
3. **16–19 s** · «Meta cumplida» con la fecha (o el avance real si no se alcanzó).
4. **19–25 s** · las rutas se elevan y se enrollan en una esfera de hilos de luz; se dibuja la última carrera y el contador llega al total.

El escenario es una maqueta 3D nocturna hecha con datos de OpenStreetMap (edificios, calles, parques, agua) y relieve real con curvas de nivel. La música se sintetiza en el navegador, así que no tiene derechos de terceros.

Las cifras salen de tus datos: nada se inventa. Las carreras sin GPS suman al contador pero no se dibujan; las que hiciste en otra ciudad suman y aparecen en la esfera final.

## Uso

Necesitas Chrome o Edge de escritorio (usa WebGL 2 y WebCodecs).

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

1. Arrastra tus archivos.
2. Elige año, meta anual e hitos (se sugieren a partir de tus datos; puedes renombrarlos, por ejemplo «Medio Maratón CDMX»).
3. **Generar vista previa** → revisa con el reproductor o con **Ver 4 cuadros fijos**.
4. **Exportar MP4**. Se renderiza cuadro por cuadro, no es una grabación de pantalla.

En Chrome para Linux el audio sale en Opus (ese navegador no codifica AAC). Para Instagram conviértelo sin recodificar el video:

```bash
ffmpeg -i resumen-run-2026.mp4 -c:v copy -c:a aac -b:a 192k resumen-run-2026-aac.mp4
```

## Publicarlo en GitHub Pages

Settings → Pages → *Deploy from a branch* → `main` / `(root)`. No hay paso de compilación: todas las dependencias están en `vendor/`.

## Privacidad

- Los archivos se leen localmente con JavaScript; no se suben.
- Lo único que sale a internet son consultas del mapa de la zona (Overpass API de OpenStreetMap, teselas de relieve y Nominatim para el nombre de la ciudad). No requiere llaves de API.
- `.gitignore` excluye zips y tracks para que no subas tus datos por accidente.

## Estructura

```
index.html        interfaz
js/parsers.js     Samsung Health, Strava, GPX, TCX, FIT
js/plan.js        ciudad base, calendario, hitos, cámara
js/osm.js         OpenStreetMap + relieve + curvas de nivel
js/scene.js       escena Three.js (ciudad, rutas, esfera)
js/hud.js         textos en pantalla (zona segura de Reels)
js/audio.js       música generada por código
js/export.js      MP4 con WebCodecs + mp4-muxer
vendor/           three.js, zip.js, mp4-muxer, fuente Inter
```

## Créditos

Mapa © colaboradores de OpenStreetMap (ODbL). Relieve: Mapzen Terrain Tiles (AWS Open Data). three.js, zip.js, mp4-muxer e Inter bajo sus respectivas licencias.
