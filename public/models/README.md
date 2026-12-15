# Modelos `.glb` externos (Sketchfab / Blender / Image-to-3D)

Acá podés soltar modelos `.glb` descargados de Sketchfab o exportados desde Blender y el juego los reemplaza automáticamente (con fallback al modelo procedural si falta o está desactivado).

## Cómo activar tu VTOL de Sketchfab en 2 pasos

1. Copiá el archivo descargado adentro de esta carpeta (`public/models/`) con el nombre `vtol.glb`.
2. Abrí `public/models/manifest.json` y cambiá `"enabled": false` por `"enabled": true` en `"air_vtol"`:
   ```json
   "air_vtol": {
     "file": "vtol.glb",
     "enabled": true,
     "targetSize": 9.6,
     "rotationYDeg": 0,
     "offsetY": 0,
     "playAnimations": true
   }
   ```
3. Si el modelo queda mirando para atrás o de costado, ajustá `"rotationYDeg"` (`90`, `-90` o `180`).
   Si querés cambiar su tamaño, modificá `"targetSize"` (en unidades del juego).

> **Tip:** La clave `"air_vtol"` aplica automáticamente a los 3 VTOL (Transporte, UAV y CAS). Si querés un modelo distinto solo para el CAS, activá `"air_vtol_cas"` (o `"air_vtol_transport"` / `"air_vtol_uav"`).

## Todas las claves válidas para `manifest.json`

### Aeronaves Xiscars
- `air_vtol` (aplica a todos los VTOL salvo que haya clave específica)
- `air_vtol_transport`, `air_vtol_uav`, `air_vtol_cas`, `air_kamikaze`

### Vehículos y Mecas
- **Felswand:** `felswand_transport`, `felswand_breacher`
- **Vesp:** `vesp_fumigator`, `vesp_hunter`, `vesp_scarab`
- **Xiscars:** `xiscars_uav`, `xiscars_automaton`

### Infantería (cada soldado individual de la escuadra)
- **Felswand:** `felswand_sapper`, `felswand_rifle`, `felswand_guard`, `felswand_mortar`
- **Vesp:** `vesp_sapper`, `vesp_levy`, `vesp_elite`, `vesp_celadora`
- **Xiscars:** `xiscars_tech`, `xiscars_active`, `xiscars_guard`

### Edificios (`bldg_<faccion>_<tipo>`)
- `<faccion>`: `felswand`, `vesp`, `xiscars`
- `<tipo>`: `hq`, `tier2`, `tier3`, `arsenal`, `pillbox`
- Ejemplo: `bldg_xiscars_hq`, `bldg_felswand_pillbox`, `bldg_vesp_tier3`

## Opciones por entrada
- `file`: nombre del `.glb` en `public/models/` (soporta subcarpetas como `"xiscars/vtol.glb"`).
- `enabled`: `true` para cargarlo, `false` para ignorarlo sin errores 404.
- `targetSize`: tamaño máximo deseado en unidades del mapa (normaliza automáticamente modelos gigantes o diminutos de Sketchfab).
- `scale`: multiplicador adicional sobre `targetSize` (por defecto `1.0`).
- `rotationYDeg` / `rotationXDeg` / `rotationZDeg`: corrección de orientación en grados (en Zenith, el frente de la unidad apunta hacia `+Z`).
- `offsetY`: desplazamiento vertical extra tras apoyar la base del modelo en `y = 0`.
- `playAnimations`: `true` para reproducir clips embebidos en el `.glb` (rotores, turbinas, caminar).
- `animationSpeed`: velocidad de reproducción de animaciones (por defecto `1.0`).
- `teamColorTint`: `0` deja intactas las texturas originales de Sketchfab; `0.15` mezcla un tinte sutil del color del jugador.

