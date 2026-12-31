import { MAX_CHARGE } from '../config/balance'
import { clamp, rng } from '../core/math'
import { bowBodies, matchRelease, resonate } from './BowBody'

type Layer = [
  texture: 'tone' | 'noise',
  fromHz: number,
  toHz: number,
  peak: number,
  duration: number,
  delay?: number,
  attack?: number,
]

// Frequencies are material resonances, in Hz. Short overlapping envelopes separate
// the woody knock, string release, shaft hiss and tail of a shot, for example.
const effects = {
  shot: [
    ['noise', 4230, 2610, 0.39, 0.048, 0, 0.001],
    ['tone', 153, 83, 0.24, 0.16],
    ['noise', 740, 590, 0.32, 0.16],
    ['tone', 233, 218, 0.148, 0.39, 0.003],
    ['tone', 494, 439, 0.081, 0.23, 0.005],
    ['tone', 732, 690, 0.033, 0.31, 0.019],
    ['noise', 3420, 1690, 0.125, 0.31, 0.025, 0.028],
    ['noise', 1560, 470, 0.34, 0.32, 0.01, 0.029],
  ],
  draw: [
    ['noise', 420, 1290, 0.09, MAX_CHARGE, 0, 0.51],
    ['tone', 104, 142, 0.019, MAX_CHARGE, 0, 0.59],
    ['noise', 960, 330, 0.086, 0.13, 0.1],
    ['tone', 195, 171, 0.032, 0.16, 0.112],
    ['noise', 1100, 480, 0.066, 0.09, 0.22],
    ['tone', 264, 248, 0.03, 0.104, 0.232],
    ['noise', 710, 331, 0.08, 0.12, 0.49],
    ['noise', 710, 492, 0.05, 0.17, 0.67],
    ['tone', 1120, 1330, 0.071, 0.11, MAX_CHARGE - 0.022],
  ],
  whizz: [
    ['noise', 3000, 510, 0.38, 0.24, 0, 0.034],
    ['tone', 1740, 610, 0.027, 0.17, 0.006, 0.02],
  ],
  stone: [
    ['noise', 3300, 950, 0.35, 0.09],
    ['tone', 465, 170, 0.24, 0.1],
    ['tone', 2130, 2090, 0.075, 0.18, 0.009],
    ['noise', 4900, 2410, 0.14, 0.1, 0.05],
    ['noise', 2180, 1480, 0.16, 0.075, 0.12],
    ['noise', 2600, 1470, 0.09, 0.064, 0.149],
  ],
  floor: [
    ['noise', 640, 300, 0.5, 0.18],
    ['tone', 190, 92, 0.24, 0.12],
    ['noise', 2600, 760, 0.17, 0.17, 0.024],
  ],
  step: [
    ['tone', 101, 64, 0.035, 0.12],
    ['noise', 416, 171, 0.26, 0.17, 0, 0.01],
    ['noise', 2870, 1230, 0.087, 0.11, 0.008],
    ['noise', 1010, 420, 0.13, 0.16, 0.045],
    ['noise', 1670, 820, 0.11, 0.127, 0.026],
    ['noise', 2230, 2060, 0.038, 0.07, 0.092],
  ],
  shield: [
    ['tone', 610, 540, 0.19, 0.32],
    ['tone', 1860, 1810, 0.081, 0.19],
    ['noise', 4700, 820, 0.39, 0.13],
  ],
  hurt: [
    ['tone', 159, 53, 0.37, 0.25],
    ['noise', 1410, 260, 0.58, 0.26],
    ['noise', 395, 110, 0.59, 0.33],
  ],
  confirm: [
    ['tone', 1360, 740, 0.062, 0.13],
    ['noise', 3550, 2250, 0.226, 0.069, 0, 0.001],
    ['noise', 2430, 920, 0.182, 0.078, 0.011, 0.003],
  ],
  kill: [
    ['tone', 222, 50, 0.31, 0.69],
    ['noise', 2200, 100, 0.46, 0.76, 0, 0.05],
    ['noise', 4100, 3200, 0.12, 0.22, 0.13],
    ['tone', 1690, 1410, 0.055, 0.3, 0.148],
  ],
  respawn: [
    ['noise', 460, 3190, 0.24, 0.68, 0, 0.28],
    ['tone', 310, 830, 0.074, 0.46, 0.06, 0.21],
  ],
  xp: [
    ['noise', 4480, 2710, 0.136, 0.036, 0, 0.001],
    ['tone', 1435, 1430, 0.049, 0.293],
    ['tone', 1443, 1438, 0.019, 0.322, 0.003],
    ['tone', 3275, 3242, 0.024, 0.172, 0.002],
    ['tone', 2113, 2097, 0.029, 0.34, 0.024],
    ['noise', 3510, 2670, 0.053, 0.086, 0.056, 0.013],
    ['tone', 4071, 4052, 0.019, 0.153, 0.058],
  ],
  level: [
    ['noise', 1832, 421, 0.12, 0.124, 0, 0.005],
    ['noise', 319, 1090, 0.264, 0.35, 0, 0.112],
    ['noise', 1130, 4560, 0.128, 0.461, 0, 0.128],
    ['tone', 478, 1323, 0.038, 0.553, 0.03, 0.136],
    ['tone', 1119, 1136, 0.092, 0.49, 0.12, 0.029],
    ['tone', 2268, 2249, 0.043, 0.416, 0.133, 0.031],
    ['tone', 2782, 2772, 0.03, 0.32, 0.18, 0.021],
    ['tone', 3393, 3350, 0.02, 0.299, 0.267, 0.014],
    ['noise', 4800, 3060, 0.093, 0.173, 0.259, 0.021],
  ],
  heal: [
    ['noise', 2480, 1630, 0.115, 0.093, 0, 0.002],
    ['noise', 492, 1250, 0.17, 0.26, 0, 0.042],
    ['noise', 1840, 3390, 0.057, 0.22, 0.019, 0.075],
    ['tone', 460, 950, 0.034, 0.26, 0, 0.024],
    ['tone', 655, 662, 0.071, 0.408, 0.042, 0.019],
    ['tone', 1510, 1524, 0.037, 0.302, 0.061, 0.023],
    ['tone', 2530, 2512, 0.023, 0.169, 0.036, 0.018],
    ['tone', 2691, 2662, 0.018, 0.215, 0.093, 0.008],
    ['noise', 3420, 1790, 0.053, 0.092, 0.089, 0.007],
  ],
  leopard: [
    ['noise', 2380, 480, 0.182, 0.139, 0, 0.007],
    ['noise', 323, 740, 0.186, 0.311, 0, 0.074],
    ['tone', 380, 785, 0.026, 0.208, 0, 0.085],
    ['noise', 1980, 360, 0.153, 0.412, 0.094, 0.049],
    ['tone', 774, 777, 0.078, 0.58, 0.097, 0.038],
    ['tone', 1590, 1571, 0.044, 0.406, 0.119, 0.034],
    ['tone', 3095, 3032, 0.026, 0.346, 0.128, 0.021],
    ['tone', 224, 149, 0.076, 0.51, 0.117, 0.078],
    ['noise', 3460, 2860, 0.117, 0.225, 0.215, 0.014],
    ['tone', 2270, 2230, 0.034, 0.378, 0.221, 0.019],
  ],
  claw: [
    ['noise', 4800, 460, 0.39, 0.32, 0, 0.04],
    ['noise', 2500, 330, 0.25, 0.28, 0.064, 0.04],
  ],
  ui: [
    ['tone', 780, 610, 0.11, 0.09],
    ['noise', 1700, 600, 0.1, 0.05],
  ],
  win: [
    ['noise', 330, 3600, 0.34, 0.9, 0, 0.15],
    ['tone', 420, 1580, 0.14, 0.85, 0, 0.22],
  ],
  lose: [
    ['noise', 540, 110, 0.34, 0.9, 0, 0.15],
    ['tone', 420, 80, 0.14, 0.85, 0, 0.22],
  ],
  cricket: [
    ['noise', 3600, 3900, 0.069, 0.12, 0, 0.025],
    ['tone', 3420, 3360, 0.029, 0.057, 0.046, 0.011],
    ['tone', 3480, 3340, 0.03, 0.061, 0.164, 0.011],
    ['noise', 3550, 3840, 0.064, 0.12, 0.152, 0.026],
  ],
  leaves: [
    ['noise', 1540, 960, 0.037, 0.82, 0, 0.26],
    ['noise', 3730, 1750, 0.036, 0.33, 0.124, 0.059],
    ['noise', 4720, 2160, 0.032, 0.2, 0.31, 0.047],
    ['noise', 5110, 1590, 0.024, 0.32, 0.48, 0.07],
  ],
  // Alternate heel, grit, damp leather and a sliding sole. The first impact
  // stays close to contact; the softer scuffs follow the weight transfer.
  grit: [
    ['noise', 320, 186, 0.24, 0.14, 0, 0.008],
    ['noise', 2280, 1760, 0.092, 0.094, 0.012],
    ['noise', 3160, 1920, 0.075, 0.077, 0.042],
    ['noise', 1700, 1280, 0.125, 0.083, 0.071],
    ['noise', 3510, 2430, 0.053, 0.067, 0.096],
  ],
  tread: [
    ['noise', 890, 430, 0.17, 0.145, 0, 0.011],
    ['noise', 230, 168, 0.24, 0.16, 0.012, 0.014],
    ['noise', 2350, 1380, 0.097, 0.137, 0.046, 0.022],
    ['noise', 1250, 1060, 0.096, 0.113, 0.068, 0.026],
  ],
  scuff: [
    ['noise', 660, 290, 0.2, 0.13, 0, 0.014],
    ['noise', 1900, 1730, 0.115, 0.185, 0.023, 0.047],
    ['noise', 4100, 1730, 0.051, 0.146, 0.053, 0.03],
    ['noise', 760, 540, 0.059, 0.12, 0.11, 0.014],
  ],
  // Smaller contacts have less ringing mass. A pile of crystals scatters
  // multiple brittle edges over time without consuming extra spatial voices.
  splinter: [
    ['noise', 5070, 3900, 0.131, 0.025, 0, 0.001],
    ['tone', 2421, 2395, 0.063, 0.115],
    ['tone', 3627, 3609, 0.038, 0.085, 0.002],
    ['noise', 2100, 3940, 0.077, 0.064, 0.025],
  ],
  shimmer: [
    ['noise', 1200, 3900, 0.078, 0.173, 0, 0.024],
    ['tone', 1575, 1559, 0.054, 0.244, 0.007, 0.015],
    ['tone', 2640, 2635, 0.029, 0.191, 0.039, 0.006],
    ['tone', 3771, 3830, 0.031, 0.095, 0.032],
  ],
  cluster: [
    ['noise', 3600, 1810, 0.19, 0.117],
    ['tone', 947, 936, 0.087, 0.4],
    ['tone', 2431, 2383, 0.062, 0.159, 0.012],
    ['noise', 5340, 2890, 0.083, 0.086, 0.058],
    ['tone', 3298, 3220, 0.032, 0.178, 0.106],
    ['noise', 2740, 1980, 0.079, 0.062, 0.147],
  ],
  // Raising a ward, deflecting a strike and losing the last plate are
  // distinguishable even at identical pitch and playback level.
  ward: [
    ['noise', 706, 3610, 0.185, 0.46, 0, 0.11],
    ['tone', 824, 867, 0.12, 0.49, 0.048, 0.051],
    ['tone', 1852, 1840, 0.043, 0.238, 0.071],
  ],
  deflect: [
    // A glancing hit excites the same plate as the first block. Keep its
    // lower modes audible under the scrape as the shaft slides off the rim.
    ['noise', 4230, 1580, 0.165, 0.027, 0, 0.0008],
    ['tone', 315, 227, 0.075, 0.067, 0, 0.001],
    ['tone', 607, 576, 0.075, 0.313, 0.001, 0.002],
    ['tone', 929, 925, 0.038, 0.148, 0.001, 0.001],
    ['tone', 1857, 1842, 0.047, 0.16, 0.002, 0.001],
    ['noise', 1190, 4380, 0.158, 0.119, 0.003, 0.018],
    ['noise', 3720, 1640, 0.135, 0.117, 0.019, 0.027],
    ['tone', 2417, 1970, 0.047, 0.159, 0.027, 0.019],
  ],
  fracture: [
    ['noise', 4250, 870, 0.37, 0.124],
    ['tone', 435, 235, 0.25, 0.252],
    ['noise', 1680, 430, 0.38, 0.23, 0.024],
    ['tone', 2514, 2173, 0.106, 0.22, 0.053],
    ['noise', 4850, 2820, 0.139, 0.084, 0.129],
    ['tone', 3335, 3322, 0.058, 0.155, 0.172],
    ['noise', 3060, 1230, 0.091, 0.091, 0.231],
  ],
  chip: [
    ['noise', 2200, 4660, 0.25, 0.065],
    ['tone', 2770, 1970, 0.08, 0.193, 0.009],
    ['noise', 4680, 1830, 0.25, 0.072, 0.083],
    ['noise', 3760, 2740, 0.135, 0.057, 0.119],
  ],
  mortar: [
    ['noise', 718, 226, 0.37, 0.189],
    ['noise', 2240, 860, 0.19, 0.276, 0.023, 0.056],
    ['noise', 730, 310, 0.22, 0.186, 0.067],
  ],
  brush: [
    ['noise', 2312, 690, 0.36, 0.148],
    ['noise', 468, 243, 0.39, 0.212, 0.014],
    ['noise', 1593, 509, 0.17, 0.254, 0.031, 0.032],
  ],
  // A leather grip gives immediate feedback. Air builds as the wrist turns,
  // then the edge rings across the centre of the swing, around 70 ms.
  slash: [
    ['noise', 1150, 480, 0.21, 0.068, 0, 0.004],
    ['noise', 4320, 1740, 0.18, 0.065, 0.004, 0.005],
    ['noise', 1410, 3490, 0.23, 0.103, 0.009, 0.039],
    ['noise', 4450, 810, 0.31, 0.157, 0.033, 0.033],
    ['tone', 2960, 2770, 0.049, 0.137, 0.053, 0.011],
    ['tone', 4420, 4280, 0.025, 0.109, 0.055, 0.009],
    ['noise', 2190, 495, 0.25, 0.157, 0.069, 0.015],
  ],
  // Sharp dagger impact accent: faster metallic entry transient and steel
  // edge bite atop a tighter low thump to distinguish melee hits from arrows.
  cleave: [
    ['noise', 4480, 1180, 0.49, 0.078, 0, 0.0015],
    ['tone', 2160, 1510, 0.092, 0.115, 0.001, 0.0015],
    ['tone', 3460, 2740, 0.046, 0.082, 0.002, 0.001],
    ['tone', 184, 59, 0.34, 0.175, 0, 0.002],
    ['noise', 940, 215, 0.42, 0.195, 0.004, 0.003],
    ['noise', 2850, 970, 0.21, 0.138, 0.027, 0.015],
    ['noise', 560, 234, 0.29, 0.127, 0.036, 0.011],
    ['tone', 2790, 2724, 0.033, 0.114, 0.052, 0.002],
    ['noise', 4320, 1740, 0.119, 0.075, 0.053, 0.004],
  ],
  // The shorter return stroke drags over the material before the guard
  // springs free. Keep that second event in the same spatial source.
  backcut: [
    ['noise', 3770, 1890, 0.39, 0.073, 0, 0.001],
    ['tone', 1700, 1130, 0.076, 0.074, 0.002, 0.003],
    ['tone', 142, 68, 0.237, 0.148, 0, 0.003],
    ['noise', 720, 228, 0.31, 0.186, 0.006, 0.008],
    ['noise', 2180, 690, 0.25, 0.109, 0.004, 0.033],
    ['noise', 4890, 3280, 0.27, 0.067, 0.038, 0.001],
    ['tone', 3120, 2960, 0.057, 0.143, 0.038, 0.002],
    ['tone', 1970, 1920, 0.037, 0.112, 0.043, 0.004],
  ],
  // A glancing blade excites the same plate as an arrow but scrapes
  // across the rim twice. Fracturing the last plate still takes priority.
  parry: [
    ['noise', 4850, 3150, 0.314, 0.042, 0, 0.001],
    ['tone', 615, 577, 0.154, 0.262, 0.002, 0.001],
    ['tone', 1861, 1842, 0.064, 0.195, 0.003, 0.001],
    ['noise', 3100, 1600, 0.236, 0.126, 0.004, 0.024],
    ['tone', 257, 146, 0.106, 0.083, 0.001, 0.004],
    ['noise', 4970, 2690, 0.157, 0.069, 0.049, 0.003],
    ['tone', 2562, 2514, 0.048, 0.18, 0.053, 0.002],
    ['tone', 3810, 3785, 0.024, 0.147, 0.053, 0.002],
  ],
  // A small escapement, with the second tooth much quieter than the first.
  // Keep clock and streak transients below the snap of an incoming string.
  escapement: [
    ['noise', 1830, 810, 0.14, 0.034, 0, 0.001],
    ['tone', 1180, 1081, 0.047, 0.079, 0, 0.001],
    ['tone', 356, 261, 0.062, 0.064, 0.002, 0.002],
    ['noise', 2480, 1570, 0.087, 0.039, 0.047, 0.001],
    ['tone', 869, 816, 0.025, 0.062, 0.048, 0.002],
  ],
  // A metal clasp seats, then its loose keeper briefly rattles.
  chain: [
    ['noise', 2990, 1540, 0.159, 0.042, 0, 0.001],
    ['tone', 1090, 1050, 0.073, 0.145, 0, 0.002],
    ['tone', 2520, 2508, 0.041, 0.087, 0.002, 0.002],
    ['noise', 1960, 640, 0.19, 0.082, 0.084, 0.003],
    ['tone', 696, 683, 0.088, 0.21, 0.087, 0.002],
    ['tone', 1710, 1701, 0.067, 0.168, 0.091, 0.002],
    ['noise', 2720, 1580, 0.067, 0.043, 0.126, 0.002],
  ],
  // One short double pulse underneath the rush of an exhale. No looping
  // heartbeat, even if the player stays on their last point of health.
  clutch: [
    ['tone', 138, 62, 0.14, 0.125, 0, 0.009],
    ['noise', 325, 150, 0.16, 0.176, 0, 0.011],
    ['tone', 129, 76, 0.086, 0.154, 0.15, 0.009],
    ['noise', 1240, 439, 0.112, 0.37, 0.032, 0.078],
    ['noise', 2350, 1210, 0.045, 0.313, 0.074, 0.058],
  ],
  // A close victory releases into a struck bronze shell and an airy tail.
  narrowWin: [
    ['tone', 173, 74, 0.205, 0.244, 0, 0.007],
    ['noise', 540, 250, 0.27, 0.21, 0.002, 0.012],
    ['noise', 330, 3270, 0.24, 0.94, 0.087, 0.173],
    ['noise', 2810, 1180, 0.176, 0.129, 0.195, 0.005],
    ['tone', 472, 469, 0.139, 0.88, 0.198, 0.012],
    ['tone', 1029, 1021, 0.078, 0.64, 0.201, 0.008],
    ['tone', 1645, 1631, 0.044, 0.36, 0.2, 0.006],
    ['noise', 2090, 615, 0.085, 0.674, 0.3, 0.125],
  ],
  // Cut the common descending defeat effect before it can mask the
  // clasp or double pulse. Keep the initial mass at the victim's bearing.
  fall: [
    ['tone', 222, 93, 0.26, 0.128, 0, 0.003],
    ['noise', 2200, 495, 0.36, 0.123, 0, 0.015],
    ['noise', 580, 192, 0.32, 0.146, 0.009, 0.018],
  ],
  // Alternate the grain of the hit marker during a run of connected cuts.
  // Keep the attack immediate and the same length as the primary marker.
  confirmScrape: [
    ['tone', 1060, 640, 0.063, 0.13],
    ['noise', 2540, 1350, 0.238, 0.084, 0, 0.001],
    ['noise', 1850, 840, 0.19, 0.068, 0.013, 0.003],
  ],
  confirmNick: [
    ['tone', 1640, 902, 0.046, 0.13],
    ['noise', 4160, 2380, 0.179, 0.05, 0, 0.001],
    ['noise', 2950, 1110, 0.218, 0.062, 0.008, 0.001],
  ],
  // The first eddy is broadband. The lower pressure pulse arrives as the
  // cloth streams out, followed by a falling high band behind the runner.
  // The sole and harness are separate so an air step has no stone contact.
  rush: [
    ['noise', 3110, 1220, .138, .087, 0, .006],
    ['noise', 332, 880, .32, .168, 0, .034],
    ['noise', 1010, 192, .38, .294, .011, .074],
    ['noise', 1460, 4260, .181, .143, .016, .052],
    ['noise', 4310, 870, .121, .212, .036, .061],
    ['noise', 379, 122, .51, .267, .062, .043],
    ['noise', 1750, 343, .214, .211, .083, .071],
    ['noise', 668, 132, .37, .204, .134, .064],
    ['tone', 116, 52, .073, .147, .014, .016],
  ],
  // First the chimney, then the little inharmonic clicks of glass
  // fragments. The ring of the cage and ground contacts play separately.
  glass: [
    ['noise', 7060, 3170, .57, .039, 0, .0005],
    ['tone', 1134, 1070, .19, .073, 0, .001],
    ['noise', 2380, 5450, .31, .174, .006, .004],
    ['tone', 3419, 3398, .148, .252, .011, .001],
    ['tone', 5813, 5720, .094, .121, .027, .001],
    ['noise', 6620, 2820, .14, .131, .036, .009],
    ['tone', 2739, 2692, .097, .181, .051, .001],
    ['tone', 4312, 4260, .064, .168, .081, .002],
    ['noise', 2700, 5500, .087, .154, .105, .014],
  ],
  // Separate brittle contacts beneath the weight of the boot.
  crunch: [
    ['noise', 2950, 1000, .27, .067, 0, .001],
    ['noise', 6650, 2850, .51, .023, .002, .0005],
    ['tone', 4516, 4311, .113, .062, .005, .001],
    ['tone', 2952, 2933, .13, .059, .033, .001],
    ['noise', 7240, 3480, .39, .017, .036, .001],
    ['noise', 5560, 1650, .42, .044, .043, .001],
    ['tone', 2536, 2308, .109, .052, .083, .001],
    ['noise', 6350, 3850, .17, .09, .094, .003],
  ],
} satisfies Record<string, Layer[]>
export type Cue = keyof typeof effects
export const cues = Object.keys(effects) as Cue[]

// Compile the layered one-shots into reusable mono PCM once per AudioContext.
// An impact with four layers costs a single source node when it is triggered.
export function synthesize(cue: Cue, rate: number) {
  const layers: Layer[] = effects[cue]
  const seconds = Math.max(...layers.map(([, , , , duration, delay = 0]) => duration + delay))
  const samples = new Float32Array(Math.ceil(rate * seconds))
  const random = rng(65537 + cues.indexOf(cue))
  for (const [kind, from, to, peak, duration, delay = 0, attack = 0.004] of layers) {
    const start = Math.floor(delay * rate)
    const n = Math.floor(duration * rate)
    const ratio = (to / from) ** (1 / n)
    const decay = Math.exp(-6 / (n - attack * rate))
    let hz = from,
      phase = 0,
      low = 0,
      band = 0,
      amount = 1
    for (let i = 0; i < n; i++, hz *= ratio) {
      let value: number
      if (kind === 'tone') {
        phase += (2 * Math.PI * hz) / rate
        value = Math.sin(phase)
      } else {
        // State variable bandpass. Keep its feedback stable even at low sample rates.
        const f = 2 * Math.sin(Math.PI * Math.min(0.16, hz / rate))
        low += f * band
        band += f * (2 * random() - 1 - low - band)
        value = band
      }
      if (i >= attack * rate) amount *= decay
      samples[start + i] += value * peak * amount * Math.min(1, i / (attack * rate), (n - i - 1) / 16)
    }
  }
  return samples
}

// Keep the first wall returns symmetric. Delaying one side of a room-wide
// return creates a comb filter that pulls centred resonances to one ear.
// Only the late diffuse field spreads out, after the localisation cues.
export function reflections(samples: Float32Array, rate: number, channel: number) {
  const common = rng(1049)
  const side = rng(5013 + channel)
  let diffuse = 0
  for (let i = Math.round(0.023 * rate); i < samples.length; i++) {
    const spread = clamp((i / rate - 0.042) / 0.086, 0, 1)
    const noise = Math.sqrt(1 - spread) * (common() * 2 - 1) + Math.sqrt(spread) * (side() * 2 - 1)
    diffuse += 0.4 * (noise - diffuse)
    // Lift only the decorrelated tail. The first arrivals localise the
    // strike, while the softer lateral decay carries the scale of the room.
    samples[i] = diffuse * (0.029 + 0.014 * spread) * Math.exp((-14 * i) / rate) * Math.sqrt(48000 / rate)
  }
  for (const [time, energy] of [
    [0.013, 0.36],
    [0.029, -0.24],
    [0.047, 0.16],
    [0.081, 0.082],
  ]) {
    samples[Math.round(time * rate)] += energy
  }
}

function wind(samples: Float32Array, rate: number, channel: number) {
  const random = rng(909 + channel)
  const body = rng(1148)
  const overlap = Math.round(rate * 0.12)
  // Fixed-bandwidth filtered noise loses power at higher device rates.
  const level = Math.sqrt(rate / 48000)
  let air = 0,
    canopy = 0,
    slow = 0,
    gust = 0,
    low = 0,
    swell = 0
  for (let i = 0; i < samples.length + overlap; i++) {
    const noise = random() * 2 - 1
    air += Math.min(1, 2030 / rate) * (noise - air)
    canopy += Math.min(1, 7200 / rate) * (noise - canopy)
    slow += Math.min(1, 430 / rate) * (air - slow)
    // The long wavelengths of the breeze arrive almost together at both
    // ears. A shared low band avoids an arbitrary lateral pull in quiet gaps.
    // Keep the higher air and nearby leaf rustle independently spatialised.
    gust += Math.min(1, 395 / rate) * (2 * body() - 1 - gust)
    low += Math.min(1, 925 / rate) * (gust - low)
    swell += Math.min(1, 31 / rate) * (noise - swell)
    const rustle = (canopy - air) * (0.018 + 0.18 * swell)
    const sample = ((air - slow) * (0.067 + swell * 0.5) + low * 0.174 + rustle) * level
    if (i < samples.length) samples[i] = sample
    else {
      // Continue the noise stream over its own head at equal power.
      // Fading both ends to silence produced a little gap every 3.9 s.
      const j = i - samples.length
      const phase = (Math.PI * 0.5 * j) / (overlap - 1)
      samples[j] = samples[j] * Math.sin(phase) + sample * Math.cos(phase)
    }
  }
}

function stereo(rate: number, duration: number, fill: typeof reflections) {
  return [0, 1].map((channel) => {
    const samples = new Float32Array(Math.ceil(rate * duration))
    fill(samples, rate, channel)
    return samples
  })
}

const windDuration = 3.9
const impulseDuration = 0.49

/** CPU data only. The worker and immediate-start path run the exact same DSP. */
export function synthesizeBank(rate: number) {
  const mono = {} as Record<Cue, Float32Array>
  for (const cue of cues) mono[cue] = synthesize(cue, rate)
  matchRelease(mono.confirm, mono.confirmScrape)
  matchRelease(mono.confirm, mono.confirmNick)
  const bows = bowBodies.map((body) => {
    const samples = new Float32Array(mono.shot.length)
    resonate(mono.shot, rate, body, samples)
    return samples
  })
  return {
    rate,
    mono,
    bows,
    wind: stereo(rate, windDuration, wind),
    impulse: stereo(rate, impulseDuration, reflections),
  }
}

export type SampleBank = ReturnType<typeof synthesizeBank>

// A stale or incomplete worker message must not reach a device buffer.
export function acceptsBank(bank: SampleBank, rate: number) {
  if (bank?.rate !== rate || !cues.every((cue) => bank.mono?.[cue]?.length > 0)) return false
  const complete = (tracks: Float32Array[], count: number, length: number) =>
    Array.isArray(tracks) && tracks.length === count && tracks.every((track) => track?.length === length)
  return (
    complete(bank.bows, bowBodies.length, bank.mono.shot.length) &&
    complete(bank.wind, 2, Math.ceil(rate * windDuration)) &&
    complete(bank.impulse, 2, Math.ceil(rate * impulseDuration))
  )
}
