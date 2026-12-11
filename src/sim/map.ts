import {
  CoverCrater,
  CoverWall,
  MapId,
  MapObstacle,
  ResourcePointKind,
  StrategicPointState,
  Vec2,
  clamp,
} from './types';

// Expanded 3x-scale battlefield (360 x 220 = 79,200 sq units vs previous 17,600)
// NAV_CELL_SIZE = 4 keeps grid at 90 x 55 (4,950 cells) so A* and Fog of War stay blazing fast!
export const MAP_WIDTH = 360;
export const MAP_HEIGHT = 220;
export const NAV_CELL_SIZE = 4;
export const NAV_COLS = Math.floor(MAP_WIDTH / NAV_CELL_SIZE); // 90
export const NAV_ROWS = Math.floor(MAP_HEIGHT / NAV_CELL_SIZE); // 55

export interface MapDefinition {
  id: MapId;
  name: string;
  maxPlayers: 2 | 4;
  description: string;
  width: number;
  height: number;
  hqPositions: Vec2[];
  rallyPositions: Vec2[];
  strategicPoints: Array<{
    id: string;
    name: string;
    kind: ResourcePointKind;
    pos: Vec2;
    radius: number;
    reqBonusPerMin: number;
    alloyBonusPerMin: number;
    nacarBonusPerMin: number;
  }>;
  obstacles: MapObstacle[];
  coverWalls: CoverWall[];
  coverCraters: CoverCrater[];
}

/**
 * «Gran Paso de la Grieta» (360 × 220)
 * 3 Puntos de Victoria (A, B, C) + 6 nodos de recursos (Requisa, Aleación y Nácar Negro),
 * amplia zona de base para construir F2/F3/Arsenal, cuellos de botella para alambrado/búnkeres,
 * y abundantes barricadas/trincheras/cráteres de cobertura direccional.
 */
export const RIFT_PASS_MAP: MapDefinition = {
  id: 'rift_pass_2p',
  name: 'Gran Paso de la Grieta',
  maxPlayers: 2,
  description: 'Duelo táctico clásico Oeste vs Este con 3 carriles y 9 sectores.',
  width: MAP_WIDTH,
  height: MAP_HEIGHT,
  hqPositions: [
    { x: 30, z: 110 },
    { x: 330, z: 110 },
  ],
  rallyPositions: [
    { x: 48, z: 110 },
    { x: 312, z: 110 },
  ],
  strategicPoints: [
    // 3 Strategic Victory Points (center vertical axis)
    {
      id: 'A',
      name: 'Cresta Norte (VP)',
      kind: 'vp',
      pos: { x: 180, z: 34 },
      radius: 10.5,
      reqBonusPerMin: 25,
      alloyBonusPerMin: 12,
      nacarBonusPerMin: 6,
    },
    {
      id: 'B',
      name: 'Fosa Central (VP)',
      kind: 'vp',
      pos: { x: 180, z: 110 },
      radius: 11.0,
      reqBonusPerMin: 30,
      alloyBonusPerMin: 14,
      nacarBonusPerMin: 8,
    },
    {
      id: 'C',
      name: 'Cañón Sur (VP)',
      kind: 'vp',
      pos: { x: 180, z: 186 },
      radius: 10.5,
      reqBonusPerMin: 25,
      alloyBonusPerMin: 12,
      nacarBonusPerMin: 6,
    },

    // 2 Requisa (Manpower) sectors (near West/East forward staging)
    {
      id: 'R1',
      name: 'Puesto de Requisa Oeste',
      kind: 'req',
      pos: { x: 106, z: 110 },
      radius: 9.5,
      reqBonusPerMin: 75,
      alloyBonusPerMin: 8,
      nacarBonusPerMin: 0,
    },
    {
      id: 'R2',
      name: 'Puesto de Requisa Este',
      kind: 'req',
      pos: { x: 254, z: 110 },
      radius: 9.5,
      reqBonusPerMin: 75,
      alloyBonusPerMin: 8,
      nacarBonusPerMin: 0,
    },

    // 2 Aleación (Alloy) sectors (North-West & South-East)
    {
      id: 'AL1',
      name: 'Veta de Aleación Norte',
      kind: 'alloy',
      pos: { x: 118, z: 46 },
      radius: 9.5,
      reqBonusPerMin: 15,
      alloyBonusPerMin: 46,
      nacarBonusPerMin: 0,
    },
    {
      id: 'AL2',
      name: 'Veta de Aleación Sur',
      kind: 'alloy',
      pos: { x: 242, z: 174 },
      radius: 9.5,
      reqBonusPerMin: 15,
      alloyBonusPerMin: 46,
      nacarBonusPerMin: 0,
    },

    // 2 Nácar Negro (Fuel) high-value sectors (South-West & North-East — diagonal symmetry!)
    {
      id: 'NC1',
      name: 'Pozo de Nácar Negro Sur',
      kind: 'nacar',
      pos: { x: 118, z: 174 },
      radius: 9.5,
      reqBonusPerMin: 10,
      alloyBonusPerMin: 10,
      nacarBonusPerMin: 34,
    },
    {
      id: 'NC2',
      name: 'Pozo de Nácar Negro Norte',
      kind: 'nacar',
      pos: { x: 242, z: 46 },
      radius: 9.5,
      reqBonusPerMin: 10,
      alloyBonusPerMin: 10,
      nacarBonusPerMin: 34,
    },
  ],

  obstacles: [
    // Major canyon cliffs separating North, Mid, and South lanes (block LOS & LOF!)
    { id: 'cliff_nw', pos: { x: 136, z: 76 }, radius: 11.5, height: 11.0, blocksLos: true, kind: 'cliff' },
    { id: 'cliff_ne', pos: { x: 224, z: 76 }, radius: 11.5, height: 11.0, blocksLos: true, kind: 'cliff' },
    { id: 'cliff_sw', pos: { x: 136, z: 144 }, radius: 11.5, height: 11.0, blocksLos: true, kind: 'cliff' },
    { id: 'cliff_se', pos: { x: 224, z: 144 }, radius: 11.5, height: 11.0, blocksLos: true, kind: 'cliff' },

    // Flanking monolith ruins near Point B
    { id: 'pillar_w', pos: { x: 148, z: 110 }, radius: 6.0, height: 7.5, blocksLos: true, kind: 'ruin' },
    { id: 'pillar_e', pos: { x: 212, z: 110 }, radius: 6.0, height: 7.5, blocksLos: true, kind: 'ruin' },

    // Outer flank rock mesas shielding base approaches
    { id: 'ridge_nw', pos: { x: 82, z: 54 }, radius: 8.5, height: 8.5, blocksLos: true, kind: 'rock' },
    { id: 'ridge_ne', pos: { x: 278, z: 54 }, radius: 8.5, height: 8.5, blocksLos: true, kind: 'rock' },
    { id: 'ridge_sw', pos: { x: 82, z: 166 }, radius: 8.5, height: 8.5, blocksLos: true, kind: 'rock' },
    { id: 'ridge_se', pos: { x: 278, z: 166 }, radius: 8.5, height: 8.5, blocksLos: true, kind: 'rock' },

    // Mid-ridge crags between A-B and B-C
    { id: 'crag_n', pos: { x: 180, z: 70 }, radius: 6.5, height: 7.0, blocksLos: true, kind: 'rock' },
    { id: 'crag_s', pos: { x: 180, z: 150 }, radius: 6.5, height: 7.0, blocksLos: true, kind: 'rock' },
  ],

  coverWalls: [
    // Point A (Cresta Norte) flanking sandbags
    { id: 'wall_a_w', a: { x: 166, z: 26 }, b: { x: 166, z: 42 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },
    { id: 'wall_a_e', a: { x: 194, z: 26 }, b: { x: 194, z: 42 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },

    // Point B (Fosa Central) heavy steel barricades
    { id: 'wall_b_w', a: { x: 165, z: 100 }, b: { x: 165, z: 120 }, height: 1.5, coverType: 'heavy', kind: 'barricade' },
    { id: 'wall_b_e', a: { x: 195, z: 100 }, b: { x: 195, z: 120 }, height: 1.5, coverType: 'heavy', kind: 'barricade' },

    // Point C (Cañón Sur) flanking sandbags
    { id: 'wall_c_w', a: { x: 166, z: 178 }, b: { x: 166, z: 194 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },
    { id: 'wall_c_e', a: { x: 194, z: 178 }, b: { x: 194, z: 194 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },

    // Forward base perimeter trench walls (West & East)
    { id: 'wall_base_w_n', a: { x: 76, z: 90 }, b: { x: 80, z: 104 }, height: 1.4, coverType: 'heavy', kind: 'trench_wall' },
    { id: 'wall_base_w_s', a: { x: 80, z: 116 }, b: { x: 76, z: 130 }, height: 1.4, coverType: 'heavy', kind: 'trench_wall' },
    { id: 'wall_base_e_n', a: { x: 284, z: 90 }, b: { x: 280, z: 104 }, height: 1.4, coverType: 'heavy', kind: 'trench_wall' },
    { id: 'wall_base_e_s', a: { x: 280, z: 116 }, b: { x: 284, z: 130 }, height: 1.4, coverType: 'heavy', kind: 'trench_wall' },

    // Cover near Resource Points (Alloy & Nácar Negro)
    { id: 'wall_al1', a: { x: 130, z: 38 }, b: { x: 130, z: 52 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    { id: 'wall_nc2', a: { x: 230, z: 38 }, b: { x: 230, z: 52 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    { id: 'wall_nc1', a: { x: 130, z: 168 }, b: { x: 130, z: 182 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    { id: 'wall_al2', a: { x: 230, z: 168 }, b: { x: 230, z: 182 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },

    // Mid-lane Requisa cover
    { id: 'wall_r1', a: { x: 118, z: 103 }, b: { x: 118, z: 117 }, height: 1.35, coverType: 'heavy', kind: 'barricade' },
    { id: 'wall_r2', a: { x: 242, z: 103 }, b: { x: 242, z: 117 }, height: 1.35, coverType: 'heavy', kind: 'barricade' },
  ],

  coverCraters: [
    { id: 'crater_nw', pos: { x: 152, z: 52 }, radius: 4.4, coverType: 'light', kind: 'crater' },
    { id: 'crater_ne', pos: { x: 208, z: 52 }, radius: 4.4, coverType: 'light', kind: 'crater' },
    { id: 'crater_sw', pos: { x: 152, z: 168 }, radius: 4.4, coverType: 'light', kind: 'crater' },
    { id: 'crater_se', pos: { x: 208, z: 168 }, radius: 4.4, coverType: 'light', kind: 'crater' },
    { id: 'crater_b_nw', pos: { x: 156, z: 90 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'crater_b_ne', pos: { x: 204, z: 90 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'crater_b_sw', pos: { x: 156, z: 130 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'crater_b_se', pos: { x: 204, z: 130 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'crater_w_mid', pos: { x: 92, z: 110 }, radius: 4.2, coverType: 'light', kind: 'crater' },
    { id: 'crater_e_mid', pos: { x: 268, z: 110 }, radius: 4.2, coverType: 'light', kind: 'crater' },
  ],
};

/**
 * «Cruce de las Cuatro Grietas» (360 × 280)
 * Mapa simétrico para 2 a 4 jugadores (2v2, FFA de 3/4, o 1+IA vs 2).
 * Spawns ordenados por flancos [NO, SO, NE, SE] para mantener aliados en el mismo lado.
 */
export const CROSSROADS_4P_MAP: MapDefinition = {
  id: 'crossroads_4p',
  name: 'Cruce de las Cuatro Grietas',
  maxPlayers: 4,
  description: 'Cuenca simétrica de 4 esquinas para 2v2, Todos contra Todos (3–4J) y asaltos por flancos.',
  width: 360,
  height: 280,
  hqPositions: [
    { x: 38, z: 44 },   // 0: Noroeste
    { x: 38, z: 236 },  // 1: Suroeste
    { x: 322, z: 44 },  // 2: Noreste
    { x: 322, z: 236 }, // 3: Sureste
  ],
  rallyPositions: [
    { x: 58, z: 54 },
    { x: 58, z: 226 },
    { x: 302, z: 54 },
    { x: 302, z: 226 },
  ],
  strategicPoints: [
    // 3 Puntos de Victoria (eje central Norte - Centro - Sur)
    {
      id: 'A',
      name: 'Cresta Norte (VP)',
      kind: 'vp',
      pos: { x: 180, z: 44 },
      radius: 10.5,
      reqBonusPerMin: 25,
      alloyBonusPerMin: 12,
      nacarBonusPerMin: 6,
    },
    {
      id: 'B',
      name: 'Fosa Central (VP)',
      kind: 'vp',
      pos: { x: 180, z: 140 },
      radius: 11.5,
      reqBonusPerMin: 30,
      alloyBonusPerMin: 14,
      nacarBonusPerMin: 8,
    },
    {
      id: 'C',
      name: 'Cañón Sur (VP)',
      kind: 'vp',
      pos: { x: 180, z: 236 },
      radius: 10.5,
      reqBonusPerMin: 25,
      alloyBonusPerMin: 12,
      nacarBonusPerMin: 6,
    },

    // 4 Puestos de Requisa (1 cercano a cada esquina)
    {
      id: 'R1',
      name: 'Puesto de Requisa NO',
      kind: 'req',
      pos: { x: 104, z: 44 },
      radius: 9.5,
      reqBonusPerMin: 70,
      alloyBonusPerMin: 8,
      nacarBonusPerMin: 0,
    },
    {
      id: 'R2',
      name: 'Puesto de Requisa SO',
      kind: 'req',
      pos: { x: 104, z: 236 },
      radius: 9.5,
      reqBonusPerMin: 70,
      alloyBonusPerMin: 8,
      nacarBonusPerMin: 0,
    },
    {
      id: 'R3',
      name: 'Puesto de Requisa NE',
      kind: 'req',
      pos: { x: 256, z: 44 },
      radius: 9.5,
      reqBonusPerMin: 70,
      alloyBonusPerMin: 8,
      nacarBonusPerMin: 0,
    },
    {
      id: 'R4',
      name: 'Puesto de Requisa SE',
      kind: 'req',
      pos: { x: 256, z: 236 },
      radius: 9.5,
      reqBonusPerMin: 70,
      alloyBonusPerMin: 8,
      nacarBonusPerMin: 0,
    },

    // 4 Vetas de Aleación (flancos laterales Oeste/Este)
    {
      id: 'AL1',
      name: 'Veta de Aleación NO',
      kind: 'alloy',
      pos: { x: 74, z: 112 },
      radius: 9.5,
      reqBonusPerMin: 15,
      alloyBonusPerMin: 46,
      nacarBonusPerMin: 0,
    },
    {
      id: 'AL2',
      name: 'Veta de Aleación SO',
      kind: 'alloy',
      pos: { x: 74, z: 168 },
      radius: 9.5,
      reqBonusPerMin: 15,
      alloyBonusPerMin: 46,
      nacarBonusPerMin: 0,
    },
    {
      id: 'AL3',
      name: 'Veta de Aleación NE',
      kind: 'alloy',
      pos: { x: 286, z: 112 },
      radius: 9.5,
      reqBonusPerMin: 15,
      alloyBonusPerMin: 46,
      nacarBonusPerMin: 0,
    },
    {
      id: 'AL4',
      name: 'Veta de Aleación SE',
      kind: 'alloy',
      pos: { x: 286, z: 168 },
      radius: 9.5,
      reqBonusPerMin: 15,
      alloyBonusPerMin: 46,
      nacarBonusPerMin: 0,
    },

    // 4 Pozos de Nácar Negro (anillo interior medio)
    {
      id: 'NC1',
      name: 'Pozo de Nácar NO',
      kind: 'nacar',
      pos: { x: 128, z: 96 },
      radius: 9.5,
      reqBonusPerMin: 10,
      alloyBonusPerMin: 10,
      nacarBonusPerMin: 34,
    },
    {
      id: 'NC2',
      name: 'Pozo de Nácar SO',
      kind: 'nacar',
      pos: { x: 128, z: 184 },
      radius: 9.5,
      reqBonusPerMin: 10,
      alloyBonusPerMin: 10,
      nacarBonusPerMin: 34,
    },
    {
      id: 'NC3',
      name: 'Pozo de Nácar NE',
      kind: 'nacar',
      pos: { x: 232, z: 96 },
      radius: 9.5,
      reqBonusPerMin: 10,
      alloyBonusPerMin: 10,
      nacarBonusPerMin: 34,
    },
    {
      id: 'NC4',
      name: 'Pozo de Nácar SE',
      kind: 'nacar',
      pos: { x: 232, z: 184 },
      radius: 9.5,
      reqBonusPerMin: 10,
      alloyBonusPerMin: 10,
      nacarBonusPerMin: 34,
    },
  ],
  obstacles: [
    // 4 acantilados alrededor de Fosa Central B (bloquean visión y fuego cruzado)
    { id: 'c4_cliff_nw', pos: { x: 146, z: 114 }, radius: 9.0, height: 10.5, blocksLos: true, kind: 'cliff' },
    { id: 'c4_cliff_ne', pos: { x: 214, z: 114 }, radius: 9.0, height: 10.5, blocksLos: true, kind: 'cliff' },
    { id: 'c4_cliff_sw', pos: { x: 146, z: 166 }, radius: 9.0, height: 10.5, blocksLos: true, kind: 'cliff' },
    { id: 'c4_cliff_se', pos: { x: 214, z: 166 }, radius: 9.0, height: 10.5, blocksLos: true, kind: 'cliff' },
    // 4 mesas rocosas exteriores
    { id: 'c4_rock_nw', pos: { x: 108, z: 82 }, radius: 7.0, height: 8.0, blocksLos: true, kind: 'rock' },
    { id: 'c4_rock_sw', pos: { x: 108, z: 198 }, radius: 7.0, height: 8.0, blocksLos: true, kind: 'rock' },
    { id: 'c4_rock_ne', pos: { x: 252, z: 82 }, radius: 7.0, height: 8.0, blocksLos: true, kind: 'rock' },
    { id: 'c4_rock_se', pos: { x: 252, z: 198 }, radius: 7.0, height: 8.0, blocksLos: true, kind: 'rock' },
    // 2 ruinas centrales Norte y Sur entre A-B y B-C
    { id: 'c4_pillar_n', pos: { x: 180, z: 86 }, radius: 6.0, height: 7.5, blocksLos: true, kind: 'ruin' },
    { id: 'c4_pillar_s', pos: { x: 180, z: 194 }, radius: 6.0, height: 7.5, blocksLos: true, kind: 'ruin' },
  ],
  coverWalls: [
    // VP A (Norte)
    { id: 'c4_wall_a_w', a: { x: 165, z: 36 }, b: { x: 165, z: 52 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },
    { id: 'c4_wall_a_e', a: { x: 195, z: 36 }, b: { x: 195, z: 52 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },
    // VP B (Centro - cobertura en 4 direcciones!)
    { id: 'c4_wall_b_w', a: { x: 164, z: 130 }, b: { x: 164, z: 150 }, height: 1.5, coverType: 'heavy', kind: 'barricade' },
    { id: 'c4_wall_b_e', a: { x: 196, z: 130 }, b: { x: 196, z: 150 }, height: 1.5, coverType: 'heavy', kind: 'barricade' },
    { id: 'c4_wall_b_n', a: { x: 170, z: 124 }, b: { x: 190, z: 124 }, height: 1.4, coverType: 'heavy', kind: 'trench_wall' },
    { id: 'c4_wall_b_s', a: { x: 170, z: 156 }, b: { x: 190, z: 156 }, height: 1.4, coverType: 'heavy', kind: 'trench_wall' },
    // VP C (Sur)
    { id: 'c4_wall_c_w', a: { x: 165, z: 228 }, b: { x: 165, z: 244 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },
    { id: 'c4_wall_c_e', a: { x: 195, z: 228 }, b: { x: 195, z: 244 }, height: 1.4, coverType: 'heavy', kind: 'sandbags' },
    // Pozos de Nácar Negro
    { id: 'c4_wall_nc1', a: { x: 140, z: 89 }, b: { x: 140, z: 103 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    { id: 'c4_wall_nc2', a: { x: 140, z: 177 }, b: { x: 140, z: 191 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    { id: 'c4_wall_nc3', a: { x: 220, z: 89 }, b: { x: 220, z: 103 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    { id: 'c4_wall_nc4', a: { x: 220, z: 177 }, b: { x: 220, z: 191 }, height: 1.35, coverType: 'heavy', kind: 'sandbags' },
    // Requisa exterior
    { id: 'c4_wall_r1', a: { x: 116, z: 37 }, b: { x: 116, z: 51 }, height: 1.35, coverType: 'heavy', kind: 'barricade' },
    { id: 'c4_wall_r2', a: { x: 116, z: 229 }, b: { x: 116, z: 243 }, height: 1.35, coverType: 'heavy', kind: 'barricade' },
    { id: 'c4_wall_r3', a: { x: 244, z: 37 }, b: { x: 244, z: 51 }, height: 1.35, coverType: 'heavy', kind: 'barricade' },
    { id: 'c4_wall_r4', a: { x: 244, z: 229 }, b: { x: 244, z: 243 }, height: 1.35, coverType: 'heavy', kind: 'barricade' },
  ],
  coverCraters: [
    { id: 'c4_cr_nw1', pos: { x: 146, z: 56 }, radius: 4.3, coverType: 'light', kind: 'crater' },
    { id: 'c4_cr_sw1', pos: { x: 146, z: 224 }, radius: 4.3, coverType: 'light', kind: 'crater' },
    { id: 'c4_cr_ne1', pos: { x: 214, z: 56 }, radius: 4.3, coverType: 'light', kind: 'crater' },
    { id: 'c4_cr_se1', pos: { x: 214, z: 224 }, radius: 4.3, coverType: 'light', kind: 'crater' },
    { id: 'c4_cr_mid_nw', pos: { x: 102, z: 126 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'c4_cr_mid_sw', pos: { x: 102, z: 154 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'c4_cr_mid_ne', pos: { x: 258, z: 126 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
    { id: 'c4_cr_mid_se', pos: { x: 258, z: 154 }, radius: 4.2, coverType: 'light', kind: 'rubble' },
  ],
};

export const MAPS: Record<MapId, MapDefinition> = {
  rift_pass_2p: RIFT_PASS_MAP,
  crossroads_4p: CROSSROADS_4P_MAP,
};

let activeMap: MapDefinition = RIFT_PASS_MAP;

export function getActiveMap(): MapDefinition {
  return activeMap;
}

export function setActiveMap(mapId: MapId): MapDefinition {
  activeMap = MAPS[mapId] ?? RIFT_PASS_MAP;
  return activeMap;
}

export function getTerrainHeight(
  x: number,
  z: number,
  map: MapDefinition = activeMap
): number {
  const nx = x / map.width;
  const nz = z / map.height;

  let h =
    Math.sin(nx * Math.PI * 4.0) * Math.cos(nz * Math.PI * 3.0) * 0.95 +
    Math.sin((nx + nz) * Math.PI * 6.0) * 0.4;

  const edgeFactor = Math.abs(nz - 0.5) * 2;
  h += edgeFactor * edgeFactor * 1.4;

  // Flatten generous base build zones around HQs so F2/F3/Arsenal sit cleanly level
  for (const hq of map.hqPositions) {
    const d = Math.hypot(x - hq.x, z - hq.z);
    if (d < 46) {
      const t = clamp((d - 32) / 14, 0, 1);
      h *= t;
    }
  }
  for (const sp of map.strategicPoints) {
    const d = Math.hypot(x - sp.pos.x, z - sp.pos.z);
    if (d < 16) {
      const t = clamp((d - 10) / 6, 0, 1);
      h = h * t + 0.25 * (1 - t);
    }
  }

  return h;
}

export function createInitialStrategicPoints(
  map: MapDefinition = activeMap
): StrategicPointState[] {
  return map.strategicPoints.map((sp) => ({
    id: sp.id,
    name: sp.name,
    kind: sp.kind,
    pos: { ...sp.pos },
    radius: sp.radius,
    owner: null,
    capturingTeam: null,
    captureProgress: 0,
    contested: false,
    reqBonusPerMin: sp.reqBonusPerMin,
    alloyBonusPerMin: sp.alloyBonusPerMin,
    nacarBonusPerMin: sp.nacarBonusPerMin,
  }));
}

export function isInsideMap(
  pos: Vec2,
  margin = 3,
  map: MapDefinition = activeMap
): boolean {
  return (
    pos.x >= margin &&
    pos.x <= map.width - margin &&
    pos.z >= margin &&
    pos.z <= map.height - margin
  );
}

export function clampToMap(
  pos: Vec2,
  margin = 3.5,
  map: MapDefinition = activeMap
): Vec2 {
  return {
    x: clamp(pos.x, margin, map.width - margin),
    z: clamp(pos.z, margin, map.height - margin),
  };
}

export function hasLineOfFire(
  from: Vec2,
  to: Vec2,
  map: MapDefinition = activeMap
): boolean {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-4) return true;

  for (const obs of map.obstacles) {
    if (!obs.blocksLos) continue;
    const t = ((obs.pos.x - from.x) * dx + (obs.pos.z - from.z) * dz) / lenSq;
    if (t <= 0.02 || t >= 0.98) continue;
    const cx = from.x + dx * t;
    const cz = from.z + dz * t;
    const distSqToObs = (obs.pos.x - cx) ** 2 + (obs.pos.z - cz) ** 2;
    const blockRadius = obs.radius * 0.94;
    if (distSqToObs < blockRadius * blockRadius) {
      return false;
    }
  }
  return true;
}

export function resolveObstacleCollision(
  pos: Vec2,
  radius: number,
  ignoreCoverWalls = false,
  map: MapDefinition = activeMap
): Vec2 {
  let x = clamp(pos.x, radius + 2.5, map.width - radius - 2.5);
  let z = clamp(pos.z, radius + 2.5, map.height - radius - 2.5);

  for (const obs of map.obstacles) {
    const dx = x - obs.pos.x;
    const dz = z - obs.pos.z;
    const d = Math.hypot(dx, dz);
    const minDist = obs.radius + radius;
    if (d < minDist) {
      if (d < 0.001) {
        x = obs.pos.x + minDist;
      } else {
        const push = (minDist - d) / d;
        x += dx * push;
        z += dz * push;
      }
    }
  }

  if (!ignoreCoverWalls) {
    for (const wall of map.coverWalls) {
      const abx = wall.b.x - wall.a.x;
      const abz = wall.b.z - wall.a.z;
      const lenSq = abx * abx + abz * abz;
      if (lenSq < 1e-4) continue;
      const t = clamp(((x - wall.a.x) * abx + (z - wall.a.z) * abz) / lenSq, 0, 1);
      const cx = wall.a.x + abx * t;
      const cz = wall.a.z + abz * t;
      const dx = x - cx;
      const dz = z - cz;
      const d = Math.hypot(dx, dz);
      const minDist = 0.5 + radius * 0.55;
      if (d < minDist) {
        if (d < 0.001) {
          const wLen = Math.sqrt(lenSq);
          x += (-abz / wLen) * minDist;
          z += (abx / wLen) * minDist;
        } else {
          const push = (minDist - d) / d;
          x += dx * push;
          z += dz * push;
        }
      }
    }
  }

  return {
    x: clamp(x, radius + 2.5, map.width - radius - 2.5),
    z: clamp(z, radius + 2.5, map.height - radius - 2.5),
  };
}
