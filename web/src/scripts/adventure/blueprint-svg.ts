// SPDX-License-Identifier: Apache-2.0
// Pure structured 6-Wing SVG Blueprint geometry descriptor for the Chambers Atelier.
// Zero DOM, network, or Node built-in dependencies. No style= attributes and no literal hex colors:
// uses CSS token classes and canonical shape/proof attributes from web/DESIGN.md.
import type { AtelierProgress, AtelierTierView, TierId, TierRoman } from './atelier-model.ts';

export type WingId =
  | 'wing-entity'
  | 'wing-equity'
  | 'wing-ip'
  | 'wing-vault'
  | 'wing-raise'
  | 'wing-shield';

export type CanonicalSide = 'nominal' | 'client' | 'filing' | 'court' | 'third' | 'defendant';
export type CanonicalShapeName = 'hexagon' | 'circle' | 'square-outline' | 'square' | 'triangle' | 'diamond';
export type ProofStrength = 'direct' | 'corroborating' | 'circumstantial' | 'gap';

export interface SvgPrimitive {
  tag: 'path' | 'circle' | 'rect' | 'line' | 'polyline';
  attrs: Readonly<Record<string, string | number>>;
}

export interface CanonicalShapeDescriptor {
  dataSide: CanonicalSide;
  shapeName: CanonicalShapeName;
  viewBox: '0 0 16 16';
  className: 'c-shape';
  primitive: SvgPrimitive;
}

export interface LineIconDescriptor {
  id: string;
  viewBox: '0 0 20 20';
  strokeWidth: 1.5;
  fill: 'none';
  stroke: 'currentColor';
  primitives: readonly SvgPrimitive[];
}

export interface ProofRingDescriptor {
  dataStrength: ProofStrength;
  viewBox: '0 0 24 24';
  className: 'c-proof';
  strokeWidth: 1.5;
  primitives: readonly SvgPrimitive[];
}

export interface BlueprintWingDescriptor {
  id: WingId;
  wingNumber: number;
  tierId: TierId;
  tierRoman: TierRoman;
  title: string;
  subtitle: string;
  route: string;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  anchorX: number;
  anchorY: number;
  state: 'complete' | 'active' | 'gap';
  pct: number;
  selected: boolean;
  className: string;
  shape: CanonicalShapeDescriptor;
  lineIcon: LineIconDescriptor;
  proofRing: ProofRingDescriptor;
}

export interface BlueprintConnector {
  id: string;
  fromWingId: WingId;
  toWingId: WingId;
  d: string;
  active: boolean;
  className: string;
}

export interface BlueprintHubDescriptor {
  cx: number;
  cy: number;
  radius: number;
  title: string;
  progressPct: number;
  tierRoman: TierRoman;
  tierName: string;
  className: string;
  ringCircumference: number;
  ringDashOffset: number;
}

export interface AtelierBlueprintSvgDescriptor {
  viewBox: '0 0 960 540';
  width: 960;
  height: 540;
  className: string;
  ariaLabel: string;
  hub: BlueprintHubDescriptor;
  wings: readonly BlueprintWingDescriptor[];
  connectors: readonly BlueprintConnector[];
}

/** Canonical 16x16 shapes from web/DESIGN.md section 3 (scale the viewBox, never the path). */
export const CANONICAL_SHAPES: Readonly<Record<CanonicalSide, CanonicalShapeDescriptor>> = {
  nominal: {
    dataSide: 'nominal',
    shapeName: 'hexagon',
    viewBox: '0 0 16 16',
    className: 'c-shape',
    primitive: { tag: 'path', attrs: { d: 'M8 1.5 13.6 4.75v6.5L8 14.5 2.4 11.25v-6.5Z' } },
  },
  client: {
    dataSide: 'client',
    shapeName: 'circle',
    viewBox: '0 0 16 16',
    className: 'c-shape',
    primitive: { tag: 'circle', attrs: { cx: 8, cy: 8, r: 6 } },
  },
  filing: {
    dataSide: 'filing',
    shapeName: 'square-outline',
    viewBox: '0 0 16 16',
    className: 'c-shape',
    primitive: { tag: 'rect', attrs: { x: 2.75, y: 2.75, width: 10.5, height: 10.5, fill: 'none', 'stroke-width': 1.5 } },
  },
  court: {
    dataSide: 'court',
    shapeName: 'square',
    viewBox: '0 0 16 16',
    className: 'c-shape',
    primitive: { tag: 'rect', attrs: { x: 2.5, y: 2.5, width: 11, height: 11 } },
  },
  third: {
    dataSide: 'third',
    shapeName: 'triangle',
    viewBox: '0 0 16 16',
    className: 'c-shape',
    primitive: { tag: 'path', attrs: { d: 'M8 2 14.5 13.5h-13Z' } },
  },
  defendant: {
    dataSide: 'defendant',
    shapeName: 'diamond',
    viewBox: '0 0 16 16',
    className: 'c-shape',
    primitive: { tag: 'path', attrs: { d: 'M8 1.5 14.5 8 8 14.5 1.5 8Z' } },
  },
};

/** 20x20 1.5px stroke line icons (web/DESIGN.md section 8, fill="none", stroke="currentColor"). */
export const WING_LINE_ICONS: Readonly<Record<WingId, LineIconDescriptor>> = {
  'wing-entity': {
    id: 'icon-wing-entity',
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    fill: 'none',
    stroke: 'currentColor',
    primitives: [
      { tag: 'path', attrs: { d: 'M3 16.5h14' } },
      { tag: 'path', attrs: { d: 'M5 16.5V8.5m5 8V8.5m5 8V8.5' } },
      { tag: 'path', attrs: { d: 'M3 8.5 10 3.5l7 5Z' } },
    ],
  },
  'wing-equity': {
    id: 'icon-wing-equity',
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    fill: 'none',
    stroke: 'currentColor',
    primitives: [
      { tag: 'circle', attrs: { cx: 10, cy: 10, r: 6.5 } },
      { tag: 'path', attrs: { d: 'M10 3.5V10l4.5 4.5' } },
    ],
  },
  'wing-ip': {
    id: 'icon-wing-ip',
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    fill: 'none',
    stroke: 'currentColor',
    primitives: [
      { tag: 'rect', attrs: { x: 4, y: 3, width: 12, height: 14, rx: 1.5 } },
      { tag: 'path', attrs: { d: 'M7 7.5h6M7 10.5h6M7 13.5h4' } },
    ],
  },
  'wing-vault': {
    id: 'icon-wing-vault',
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    fill: 'none',
    stroke: 'currentColor',
    primitives: [
      { tag: 'path', attrs: { d: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h3.5l1.5 2h6A1.5 1.5 0 0 1 17 8.5v6A1.5 1.5 0 0 1 15.5 16h-11A1.5 1.5 0 0 1 3 14.5Z' } },
      { tag: 'circle', attrs: { cx: 10, cy: 11.5, r: 1.5 } },
    ],
  },
  'wing-raise': {
    id: 'icon-wing-raise',
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    fill: 'none',
    stroke: 'currentColor',
    primitives: [
      { tag: 'path', attrs: { d: 'M3.5 14.5 8 10l3.5 2.5 5-6' } },
      { tag: 'path', attrs: { d: 'M13 6.5h3.5V10' } },
    ],
  },
  'wing-shield': {
    id: 'icon-wing-shield',
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    fill: 'none',
    stroke: 'currentColor',
    primitives: [
      { tag: 'path', attrs: { d: 'M10 3 16 5.5v4.5c0 3.7-2.6 6.2-6 7.5-3.4-1.3-6-3.8-6-7.5V5.5Z' } },
      { tag: 'path', attrs: { d: 'M7.5 10.2 9.3 12l3.4-3.6' } },
    ],
  },
};

/** Proof-strength ring geometry (24x24 viewBox, 1.5px stroke, web/DESIGN.md section 3). */
export function buildProofRing(strength: ProofStrength): ProofRingDescriptor {
  if (strength === 'direct') {
    return {
      dataStrength: 'direct',
      viewBox: '0 0 24 24',
      className: 'c-proof',
      strokeWidth: 1.5,
      primitives: [
        { tag: 'circle', attrs: { cx: 12, cy: 12, r: 10, fill: 'none', 'stroke-width': 1.5 } },
        { tag: 'circle', attrs: { cx: 12, cy: 12, r: 6, fill: 'none', 'stroke-width': 1.5 } },
        { tag: 'circle', attrs: { cx: 12, cy: 12, r: 2.5 } },
      ],
    };
  }
  if (strength === 'corroborating') {
    return {
      dataStrength: 'corroborating',
      viewBox: '0 0 24 24',
      className: 'c-proof',
      strokeWidth: 1.5,
      primitives: [
        { tag: 'circle', attrs: { cx: 12, cy: 12, r: 10, fill: 'none', 'stroke-width': 1.5 } },
        { tag: 'circle', attrs: { cx: 12, cy: 12, r: 6, fill: 'none', 'stroke-width': 1.5 } },
      ],
    };
  }
  if (strength === 'circumstantial') {
    return {
      dataStrength: 'circumstantial',
      viewBox: '0 0 24 24',
      className: 'c-proof',
      strokeWidth: 1.5,
      primitives: [{ tag: 'circle', attrs: { cx: 12, cy: 12, r: 10, fill: 'none', 'stroke-width': 1.5 } }],
    };
  }
  return {
    dataStrength: 'gap',
    viewBox: '0 0 24 24',
    className: 'c-proof',
    strokeWidth: 1.5,
    primitives: [
      {
        tag: 'circle',
        attrs: { cx: 12, cy: 12, r: 10, fill: 'none', 'stroke-width': 1.5, 'stroke-dasharray': '2.5 2.5' },
      },
    ],
  };
}

interface WingLayoutSpec {
  id: WingId;
  wingNumber: number;
  tierId: TierId;
  tierRoman: TierRoman;
  title: string;
  subtitle: string;
  route: string;
  side: CanonicalSide;
  x: number;
  y: number;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
}

const WING_LAYOUT: readonly WingLayoutSpec[] = [
  {
    id: 'wing-entity',
    wingNumber: 1,
    tierId: 'blueprint',
    tierRoman: 'I',
    title: 'Entity & Charter',
    subtitle: 'Jurisdiction, Articles, Written Consent',
    route: '/setup/',
    side: 'nominal',
    x: 48,
    y: 44,
    width: 248,
    height: 124,
    anchorX: 296,
    anchorY: 106,
  },
  {
    id: 'wing-equity',
    wingNumber: 2,
    tierId: 'chartered',
    tierRoman: 'II',
    title: 'Governance & Filings',
    subtitle: 'Bylaws, Agent, Annual Reports',
    route: '/template/',
    side: 'client',
    x: 356,
    y: 28,
    width: 248,
    height: 124,
    anchorX: 480,
    anchorY: 152,
  },
  {
    id: 'wing-ip',
    wingNumber: 3,
    tierId: 'founder-locked',
    tierRoman: 'III',
    title: 'Founder Equity & IP',
    subtitle: 'Vesting, 83(b) Clock, PIIA + DTSA',
    route: '/template/',
    side: 'filing',
    x: 664,
    y: 44,
    width: 248,
    height: 124,
    anchorX: 664,
    anchorY: 106,
  },
  {
    id: 'wing-vault',
    wingNumber: 4,
    tierId: 'operating-vault',
    tierRoman: 'IV',
    title: 'Operating Data Vault',
    subtitle: '6 Starter Folders, EIN, C.R.S. 8-2-113',
    route: '/rooms/',
    side: 'court',
    x: 664,
    y: 372,
    width: 248,
    height: 124,
    anchorX: 664,
    anchorY: 434,
  },
  {
    id: 'wing-raise',
    wingNumber: 5,
    tierId: 'investor-ready',
    tierRoman: 'V',
    title: 'Fundraising & Form D',
    subtitle: 'SAFE, Note, Series Seed, ROFR',
    route: '/template/',
    side: 'third',
    x: 356,
    y: 388,
    width: 248,
    height: 124,
    anchorX: 480,
    anchorY: 388,
  },
  {
    id: 'wing-shield',
    wingNumber: 6,
    tierId: 'litigation-armored',
    tierRoman: 'VI',
    title: 'Disputes & Legal Hold',
    subtitle: 'Removal Check, Hold Custody, Isolation',
    route: '/hold/',
    side: 'defendant',
    x: 48,
    y: 372,
    width: 248,
    height: 124,
    anchorX: 296,
    anchorY: 434,
  },
];

function tierViewFor(progress: AtelierProgress, tierId: TierId): AtelierTierView | undefined {
  return progress.tiers.find((t) => t.id === tierId) ?? progress.tiers[0];
}

function proofStrengthFromTier(tier: AtelierTierView): ProofStrength {
  if (tier.pct >= 100) return 'direct';
  if (tier.pct >= 67) return 'corroborating';
  if (tier.pct > 0) return 'circumstantial';
  return 'gap';
}

function wingStateFromTier(tier: AtelierTierView): 'complete' | 'active' | 'gap' {
  if (tier.status === 'complete') return 'complete';
  if (tier.status === 'active') return 'active';
  return 'gap';
}

/**
 * Generates pure structured SVG geometry for the 6-Wing Chambers Atelier Blueprint.
 * Uses CSS token classes and canonical shapes; contains zero inline style= strings or hex colors.
 */
export function buildAtelierBlueprintSvgDescriptor(
  progress: AtelierProgress,
  selectedWingId: WingId | null = null,
): AtelierBlueprintSvgDescriptor {
  const hubRadius = 74;
  const ringCircumference = Number((2 * Math.PI * hubRadius).toFixed(2));
  const clampedPct = Math.max(1, Math.min(100, progress.progressPct));
  const ringDashOffset = Number((ringCircumference * (1 - clampedPct / 100)).toFixed(2));

  const wings: BlueprintWingDescriptor[] = WING_LAYOUT.map((spec) => {
    const tier = tierViewFor(progress, spec.tierId);
    const state = tier ? wingStateFromTier(tier) : 'gap';
    const proofStrength = tier ? proofStrengthFromTier(tier) : 'gap';
    const pct = tier ? tier.pct : 0;
    const selected = selectedWingId === spec.id;
    const classes = ['atelier-wing', `atelier-wing--${state}`];
    if (state === 'gap') classes.push('c-fog');
    if (selected) classes.push('c-select');

    return {
      id: spec.id,
      wingNumber: spec.wingNumber,
      tierId: spec.tierId,
      tierRoman: spec.tierRoman,
      title: spec.title,
      subtitle: spec.subtitle,
      route: spec.route,
      x: spec.x,
      y: spec.y,
      width: spec.width,
      height: spec.height,
      centerX: spec.x + spec.width / 2,
      centerY: spec.y + spec.height / 2,
      anchorX: spec.anchorX,
      anchorY: spec.anchorY,
      state,
      pct,
      selected,
      className: classes.join(' '),
      shape: CANONICAL_SHAPES[spec.side],
      lineIcon: WING_LINE_ICONS[spec.id],
      proofRing: buildProofRing(proofStrength),
    };
  });

  const connectorPairs: readonly [WingId, WingId, string][] = [
    ['wing-entity', 'wing-equity', 'M 296 106 L 356 90'],
    ['wing-equity', 'wing-ip', 'M 604 90 L 664 106'],
    ['wing-ip', 'wing-vault', 'M 788 168 L 788 372'],
    ['wing-vault', 'wing-raise', 'M 664 434 L 604 450'],
    ['wing-raise', 'wing-shield', 'M 356 450 L 296 434'],
  ];

  const wingById = new Map(wings.map((w) => [w.id, w]));
  const connectors: BlueprintConnector[] = connectorPairs.map(([fromId, toId, d]) => {
    const fromWing = wingById.get(fromId);
    const active = fromWing ? fromWing.state === 'complete' : false;
    return {
      id: `${fromId}-to-${toId}`,
      fromWingId: fromId,
      toWingId: toId,
      d,
      active,
      className: active ? 'atelier-connector atelier-connector--active' : 'atelier-connector',
    };
  });

  return {
    viewBox: '0 0 960 540',
    width: 960,
    height: 540,
    className: 'atelier-blueprint',
    ariaLabel: `Chambers Atelier 6-Wing Architectural Blueprint, Tier ${progress.currentTier.roman} ${progress.currentTier.name}, ${progress.progressPct} percent complete`,
    hub: {
      cx: 480,
      cy: 270,
      radius: hubRadius,
      title: 'Private Room Core',
      progressPct: progress.progressPct,
      tierRoman: progress.currentTier.roman,
      tierName: progress.currentTier.name,
      className: 'atelier-hub',
      ringCircumference,
      ringDashOffset,
    },
    wings,
    connectors,
  };
}
