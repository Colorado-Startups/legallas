// SPDX-License-Identifier: Apache-2.0
// Two live audit simulators for the Chambers Atelier:
// 1. Seed VC Diligence Audit (SEALED, GAP, CLOCK, EXPOSED; routes to /template/, /rooms/, /setup/)
// 2. Founder-Dispute Stress Test (ARMORED, WATCH, VULNERABLE; routes to /hold/, /litigation/, /template/)
// Zero DOM, network, or Node built-in dependencies.
import {
  buildClauseMap,
  computeStatutoryClocks,
  normalizeEntityType,
  type AtelierChecklistItem,
  type AtelierSnapshot,
  type StatutoryClock,
} from './atelier-model.ts';

export type DiligenceStamp = 'SEALED' | 'GAP' | 'CLOCK' | 'EXPOSED';
export type DiligenceFixRoute = '/template/' | '/rooms/' | '/setup/';

export interface DiligenceAuditItem {
  id: string;
  category: string;
  title: string;
  stamp: DiligenceStamp;
  detail: string;
  statuteOrBasis: string;
  fixRoute: DiligenceFixRoute;
  fixLabel: string;
  templatePath?: string;
}

export interface SeedVcDiligenceReport {
  readinessPct: number;
  headline: string;
  counts: Readonly<Record<DiligenceStamp, number>>;
  items: readonly DiligenceAuditItem[];
  reviewNotice: string;
}

export type DisputeStamp = 'ARMORED' | 'WATCH' | 'VULNERABLE';
export type DisputeFixRoute = '/hold/' | '/litigation/' | '/template/';

export interface DisputeStressItem {
  id: string;
  scenario: 'ouster' | 'bad-behavior' | 'takeover' | 'spoliation' | 'compliance';
  title: string;
  stamp: DisputeStamp;
  detail: string;
  statuteOrBasis: string;
  fixRoute: DisputeFixRoute;
  fixLabel: string;
  templatePath?: string;
}

export interface FounderDisputeReport {
  resiliencePct: number;
  headline: string;
  counts: Readonly<Record<DisputeStamp, number>>;
  items: readonly DisputeStressItem[];
  reviewNotice: string;
}

const AUDIT_REVIEW_NOTICE =
  'Prepared from your room records. Not reviewed by a lawyer. Have your own lawyer review before relying on this check.';

function hasChecklistProof(items: readonly AtelierChecklistItem[], id: string): boolean {
  const item = items.find((entry) => entry.id === id);
  return item?.status === 'in_place' || item?.status === 'complete' || (item?.matches?.length ?? 0) > 0;
}

function hasAnyProof(items: readonly AtelierChecklistItem[], ids: readonly string[]): boolean {
  return ids.some((id) => hasChecklistProof(items, id));
}

function findClock(clocks: readonly StatutoryClock[], id: StatutoryClock['id']): StatutoryClock | undefined {
  return clocks.find((c) => c.id === id);
}

/**
 * Runs the Seed VC Diligence Audit across entity formation, governance, 83(b), IP chain,
 * Colorado restrictive covenants, starter vault, securities filings, and privilege separation.
 */
export function runSeedVcDiligenceAudit(
  snapshot: AtelierSnapshot,
  today?: string | null,
): SeedVcDiligenceReport {
  const entity = normalizeEntityType(snapshot.profile.entityType);
  const clauses = buildClauseMap(snapshot.clauseDecisions);
  const clocks = computeStatutoryClocks(snapshot, today);
  const items: DiligenceAuditItem[] = [];
  const checklist = snapshot.checklistItems;

  // 1. Entity & Jurisdiction + Foreign Authority
  const hasEntityDateAndAgent =
    entity !== 'undecided' &&
    Boolean(snapshot.profile.formationDate) &&
    Boolean(snapshot.profile.registeredAgentName || hasChecklistProof(checklist, 'compliance-and-governance.registered-agent'));
  const needsForeignQual =
    (entity === 'delaware-c-corporation' || entity === 'delaware-llc') &&
    Boolean(snapshot.profile.transactsInColorado) &&
    !hasChecklistProof(checklist, 'formation.foreign-qualification');

  if (entity === 'undecided') {
    items.push({
      id: 'vc-entity',
      category: 'Entity',
      title: 'Entity form and state of formation',
      stamp: 'GAP',
      detail: 'No entity type recorded yet. Institutional venture funds commonly ask for a C corporation.',
      statuteOrBasis: '26 U.S.C. 1202; C.R.S. 7-90-805(4)',
      fixRoute: '/setup/',
      fixLabel: 'Set entity in setup',
      templatePath: 'founders/entity-comparison.md',
    });
  } else if (needsForeignQual) {
    items.push({
      id: 'vc-entity',
      category: 'Entity',
      title: 'Entity formation and Colorado foreign authority',
      stamp: 'GAP',
      detail: 'Delaware entity transacting in Colorado has no Statement of Foreign Entity Authority recorded.',
      statuteOrBasis: 'C.R.S. 7-90-801, -802 (debt-collection bar until filed)',
      fixRoute: '/template/',
      fixLabel: 'Prepare foreign qualification',
      templatePath: 'founders/foreign-qualification.md',
    });
  } else if (!hasEntityDateAndAgent) {
    items.push({
      id: 'vc-entity',
      category: 'Entity',
      title: 'Formation date and registered agent',
      stamp: 'GAP',
      detail: 'Entity type is chosen, but formation date or registered agent record is missing.',
      statuteOrBasis: 'C.R.S. 7-90-701; 8 Del. C. 131',
      fixRoute: '/setup/',
      fixLabel: 'Complete profile dates',
    });
  } else {
    items.push({
      id: 'vc-entity',
      category: 'Entity',
      title: 'Entity formation and good standing posture',
      stamp: 'SEALED',
      detail: 'Entity type, formation date, and registered agent record are in place.',
      statuteOrBasis: 'C.R.S. 7-90-701; 8 Del. C. 102, 131',
      fixRoute: '/setup/',
      fixLabel: 'Review setup',
    });
  }

  // 2. Charter, Bylaws / Operating Agreement, and CO opt-ins
  const isLlc = entity === 'colorado-llc' || entity === 'delaware-llc';
  const hasCharter = hasChecklistProof(checklist, 'formation.formation-document');
  const hasBylawsOrOa = isLlc
    ? hasChecklistProof(checklist, 'formation.operating-agreement')
    : hasChecklistProof(checklist, 'formation.bylaws');
  const coTrap =
    entity === 'colorado-corporation' &&
    (clauses['co-cumulative-voting'] === 'keep-cumulative' || clauses['co-written-consent'] === 'unanimous-default');

  if (coTrap) {
    items.push({
      id: 'vc-governance',
      category: 'Governance',
      title: 'Colorado Articles opt-ins (written consent and cumulative voting)',
      stamp: 'EXPOSED',
      detail: 'Colorado defaults (unanimous written consent or cumulative voting) remain active and block majority action.',
      statuteOrBasis: 'C.R.S. 7-102-102(3); C.R.S. 7-107-104',
      fixRoute: '/template/',
      fixLabel: 'Review CO Articles clauses',
      templatePath: 'founders/colorado-corporation-articles.md',
    });
  } else if (!hasCharter || !hasBylawsOrOa) {
    items.push({
      id: 'vc-governance',
      category: 'Governance',
      title: isLlc ? 'Operating agreement and formation certificate' : 'Charter, bylaws, and organizational consent',
      stamp: 'GAP',
      detail: 'Formation charter or governing agreement proof is not yet matched in the room.',
      statuteOrBasis: isLlc ? 'C.R.S. 7-80-108; 6 Del. C. 18-1101' : 'C.R.S. 7-102-102; 8 Del. C. 109',
      fixRoute: '/template/',
      fixLabel: 'Open formation templates',
      templatePath: isLlc ? 'founders/colorado-llc-operating-agreement.md' : 'founders/colorado-corporation-bylaws.md',
    });
  } else {
    items.push({
      id: 'vc-governance',
      category: 'Governance',
      title: 'Charter and governing agreement',
      stamp: 'SEALED',
      detail: 'Governing documents and charter posture are recorded.',
      statuteOrBasis: isLlc ? 'C.R.S. 7-80-108; 6 Del. C. 18-1101' : 'C.R.S. 7-102-102; 8 Del. C. 109',
      fixRoute: '/template/',
      fixLabel: 'View templates',
    });
  }

  // 3. Founder Vesting & Stock Purchase
  const vestingChoice = clauses['founder-vesting'];
  const hasStockPurchase = hasAnyProof(checklist, ['founders.stock-purchase-agreement', 'founders.vesting-schedule']);
  if (vestingChoice === 'no-vesting') {
    items.push({
      id: 'vc-vesting',
      category: 'Equity',
      title: 'Founder stock vesting and repurchase terms',
      stamp: 'EXPOSED',
      detail: 'Founders hold 100% vested equity with no repurchase right; Seed investors commonly require re-vesting.',
      statuteOrBasis: 'C.R.S. 7-106-401; 8 Del. C. 160',
      fixRoute: '/template/',
      fixLabel: 'Review stock purchase template',
      templatePath: 'founders/founder-stock-purchase.md',
    });
  } else if (!vestingChoice && !hasStockPurchase) {
    items.push({
      id: 'vc-vesting',
      category: 'Equity',
      title: 'Founder stock purchase agreement and vesting',
      stamp: 'GAP',
      detail: 'Founder stock purchase and vesting schedule are not yet recorded.',
      statuteOrBasis: '26 U.S.C. 83; 15 U.S.C. 77d(a)(2)',
      fixRoute: '/template/',
      fixLabel: 'Prepare stock agreement',
      templatePath: 'founders/founder-stock-purchase.md',
    });
  } else {
    items.push({
      id: 'vc-vesting',
      category: 'Equity',
      title: 'Founder vesting and repurchase schedule',
      stamp: 'SEALED',
      detail: 'Founder vesting and repurchase terms are logged.',
      statuteOrBasis: '26 U.S.C. 83; C.R.S. 7-106-401',
      fixRoute: '/template/',
      fixLabel: 'View agreement',
      templatePath: 'founders/founder-stock-purchase.md',
    });
  }

  // 4. IRS Section 83(b) 30-day clock
  const clock83b = findClock(clocks, 'section-83b');
  if (clock83b?.state === 'overdue') {
    items.push({
      id: 'vc-83b',
      category: 'Tax Clock',
      title: 'IRS Section 83(b) 30-day election',
      stamp: 'EXPOSED',
      detail: 'The 30-day Section 83(b) postmark date has passed without a filed election record.',
      statuteOrBasis: clock83b.statute,
      fixRoute: '/setup/',
      fixLabel: 'Update 83(b) filing status',
      templatePath: 'founders/section-83b-election.md',
    });
  } else if (clock83b?.state === 'urgent' || clock83b?.state === 'open') {
    items.push({
      id: 'vc-83b',
      category: 'Tax Clock',
      title: 'IRS Section 83(b) 30-day election clock',
      stamp: 'CLOCK',
      detail: clock83b.basis,
      statuteOrBasis: clock83b.statute,
      fixRoute: '/template/',
      fixLabel: 'Prepare Form 15620 / 83(b)',
      templatePath: 'founders/section-83b-election.md',
    });
  } else if (clock83b?.state === 'unscheduled') {
    items.push({
      id: 'vc-83b',
      category: 'Tax Clock',
      title: 'IRS Section 83(b) election tracking',
      stamp: 'GAP',
      detail: 'Equity transfer, purchase, or issuance date (or explicit 83(b) due date) is not set to verify the 30-day Section 83(b) window.',
      statuteOrBasis: clock83b.statute,
      fixRoute: '/setup/',
      fixLabel: 'Record equity date',
    });
  } else {
    items.push({
      id: 'vc-83b',
      category: 'Tax Clock',
      title: 'IRS Section 83(b) election record',
      stamp: 'SEALED',
      detail:
        clock83b?.state === 'not-applicable'
          ? 'LLC profits-interest path recorded under Rev. Proc. 2001-43.'
          : 'Section 83(b) filing proof is recorded.',
      statuteOrBasis: clock83b?.statute ?? '26 U.S.C. 83(b)',
      fixRoute: '/template/',
      fixLabel: 'View 83(b) template',
      templatePath: 'founders/section-83b-election.md',
    });
  }

  // 5. IP Chain & DTSA Notice
  const ipChoice = clauses['ip-assignment'];
  const hasIpProof = hasAnyProof(checklist, [
    'intellectual-property.founder-technology-assignment',
    'intellectual-property.founder-invention-assignment',
  ]);
  if (ipChoice === 'defer-ip-assignment') {
    items.push({
      id: 'vc-ip',
      category: 'IP Chain',
      title: 'Present-tense IP assignment and DTSA notice',
      stamp: 'EXPOSED',
      detail: 'No signed invention assignment recorded; code and patents remain owned by individual authors.',
      statuteOrBasis: '17 U.S.C. 204(a); 35 U.S.C. 261; 18 U.S.C. 1833(b)',
      fixRoute: '/template/',
      fixLabel: 'Prepare invention assignment',
      templatePath: 'founders/invention-assignment.md',
    });
  } else if (ipChoice === 'hereby-assigns-future-only') {
    items.push({
      id: 'vc-ip',
      category: 'IP Chain',
      title: 'Pre-incorporation IP assignment',
      stamp: 'GAP',
      detail: 'Only future service work is assigned; prior founder work stays licensed rather than assigned.',
      statuteOrBasis: '17 U.S.C. 204(a); 35 U.S.C. 261',
      fixRoute: '/template/',
      fixLabel: 'Check Schedule 1 assignment',
      templatePath: 'founders/invention-assignment.md',
    });
  } else if (ipChoice === 'hereby-assigns-with-prior-dtsa' || hasIpProof) {
    items.push({
      id: 'vc-ip',
      category: 'IP Chain',
      title: 'Founder IP chain and DTSA immunity notice',
      stamp: 'SEALED',
      detail: 'Present-tense "hereby assigns" transfer and 18 U.S.C. 1833(b) notice are in place.',
      statuteOrBasis: '17 U.S.C. 204(a); 35 U.S.C. 261; 18 U.S.C. 1833(b)',
      fixRoute: '/template/',
      fixLabel: 'View IP template',
      templatePath: 'founders/invention-assignment.md',
    });
  } else {
    items.push({
      id: 'vc-ip',
      category: 'IP Chain',
      title: 'Founder IP assignment and DTSA notice',
      stamp: 'GAP',
      detail: 'No founder technology or invention assignment proof is matched yet.',
      statuteOrBasis: '17 U.S.C. 204(a); 35 U.S.C. 261; 18 U.S.C. 1833(b)',
      fixRoute: '/template/',
      fixLabel: 'Prepare invention assignment',
      templatePath: 'founders/invention-assignment.md',
    });
  }

  // 6. Colorado Non-Compete & Notice Compliance
  const nonCompeteChoice = clauses['co-noncompete'];
  if (nonCompeteChoice === 'out-of-state-noncompete') {
    items.push({
      id: 'vc-noncompete',
      category: 'People & Ops',
      title: 'Colorado C.R.S. 8-2-113 restrictive covenant check',
      stamp: 'EXPOSED',
      detail: 'Blanket or out-of-state non-compete risks $5,000 per-worker statutory penalty and attorney fees.',
      statuteOrBasis: 'C.R.S. 8-2-113(2), (4), (8)',
      fixRoute: '/template/',
      fixLabel: 'Fix advisor and NDA records',
      templatePath: 'founders/advisor-agreement.md',
    });
  } else if (nonCompeteChoice || hasChecklistProof(checklist, 'people.restrictive-covenants')) {
    items.push({
      id: 'vc-noncompete',
      category: 'People & Ops',
      title: 'Restrictive covenants and NDA hygiene',
      stamp: 'SEALED',
      detail: 'Colorado restrictive covenant limits and confidentiality records are accounted for.',
      statuteOrBasis: 'C.R.S. 8-2-113; C.R.S. 7-74-101',
      fixRoute: '/template/',
      fixLabel: 'View NDA record',
      templatePath: 'founders/mutual-nda-record.md',
    });
  } else {
    items.push({
      id: 'vc-noncompete',
      category: 'People & Ops',
      title: 'Advisor agreements and C.R.S. 8-2-113 notice check',
      stamp: 'GAP',
      detail: 'Restrictive covenant posture and advisor/NDA records are not yet logged.',
      statuteOrBasis: 'C.R.S. 8-2-113; 17 CFR 230.701',
      fixRoute: '/template/',
      fixLabel: 'Open advisor and NDA templates',
      templatePath: 'founders/advisor-agreement.md',
    });
  }

  // 7. Starter Data Room Folders & Cap Table
  const readyFolders = snapshot.starterFolders.filter((f) => f.guidePresent || f.fileCount > 0).length;
  const hasCapTable = hasAnyProof(checklist, ['equity.capitalization-table', 'equity.stock-ledger', 'equity.member-ledger']);
  if (snapshot.starterFolders.length >= 6 && readyFolders >= 6 && hasCapTable) {
    items.push({
      id: 'vc-dataroom',
      category: 'Data Room',
      title: 'Starter data room folders and cap table ledger',
      stamp: 'SEALED',
      detail: 'All 6 starter folders and equity ledger proof are present.',
      statuteOrBasis: 'C.R.S. 7-116-102; 8 Del. C. 220',
      fixRoute: '/rooms/',
      fixLabel: 'Inspect rooms',
    });
  } else {
    items.push({
      id: 'vc-dataroom',
      category: 'Data Room',
      title: 'Starter data room folders and cap table',
      stamp: 'GAP',
      detail: `${readyFolders}/6 starter folders active; match cap table and ledger documents before sharing.`,
      statuteOrBasis: '01_Formation through 06_Disputes_and_Compliance',
      fixRoute: '/rooms/',
      fixLabel: 'Open data room',
    });
  }

  // 8. Securities Exemption & 15-Day Form D Clock
  const clockFormD = findClock(clocks, 'sec-form-d');
  const hasOfferingProof = hasAnyProof(checklist, ['financing.exemption-decision', 'financing.form-d-and-state-notices']);
  if (clockFormD?.state === 'overdue') {
    items.push({
      id: 'vc-securities',
      category: 'Securities',
      title: 'SEC Form D and state Blue Sky notices',
      stamp: 'EXPOSED',
      detail: '15-day Form D window after first sale has elapsed without a filing record.',
      statuteOrBasis: clockFormD.statute,
      fixRoute: '/setup/',
      fixLabel: 'Update Form D record',
      templatePath: 'raise/offering-record.md',
    });
  } else if (clockFormD?.state === 'urgent' || clockFormD?.state === 'open') {
    items.push({
      id: 'vc-securities',
      category: 'Securities',
      title: '15-day SEC Form D filing clock',
      stamp: 'CLOCK',
      detail: clockFormD.basis,
      statuteOrBasis: clockFormD.statute,
      fixRoute: '/template/',
      fixLabel: 'Prepare offering record',
      templatePath: 'raise/offering-record.md',
    });
  } else if (clockFormD?.state === 'filed' || hasOfferingProof || 'fundraising-instrument' in clauses) {
    items.push({
      id: 'vc-securities',
      category: 'Securities',
      title: 'Fundraising exemption and Form D posture',
      stamp: 'SEALED',
      detail: 'Financing exemption or pre-sale instrument posture is documented.',
      statuteOrBasis: '17 CFR 230.503, 230.506; C.R.S. 11-51-308(1)(p)',
      fixRoute: '/template/',
      fixLabel: 'Open raise templates',
      templatePath: 'raise/offering-record.md',
    });
  } else {
    items.push({
      id: 'vc-securities',
      category: 'Securities',
      title: 'Rule 506 offering record and instrument choice',
      stamp: 'GAP',
      detail: 'Log Rule 506(b)/(c) exemption record and select financing instrument before pitching.',
      statuteOrBasis: '17 CFR 230.502, 230.506',
      fixRoute: '/template/',
      fixLabel: 'Prepare offering record',
      templatePath: 'raise/offering-record.md',
    });
  }

  // 9. Privilege-Marked Material Separation
  const leakedPrivilegeRoom = snapshot.rooms.some((r) => r.externalShared === true && r.privilegedIsolated === false);
  const hasAnyRoom = snapshot.rooms.length > 0;
  if (leakedPrivilegeRoom) {
    items.push({
      id: 'vc-privilege',
      category: 'Privilege',
      title: 'Privilege-marked document isolation',
      stamp: 'EXPOSED',
      detail: 'An external room is flagged without privilege isolation; sharing outside waives protection.',
      statuteOrBasis: 'product-notices.md A7 (Marked privileged by you)',
      fixRoute: '/rooms/',
      fixLabel: 'Isolate room folders',
    });
  } else if (!hasAnyRoom) {
    items.push({
      id: 'vc-privilege',
      category: 'Privilege',
      title: 'Deal room and privilege separation',
      stamp: 'GAP',
      detail: 'No separated investor deal room configured yet; keep privilege-marked records in the private room.',
      statuteOrBasis: 'product-notices.md A7',
      fixRoute: '/rooms/',
      fixLabel: 'Configure deal room',
    });
  } else {
    items.push({
      id: 'vc-privilege',
      category: 'Privilege',
      title: 'Room separation for privilege-marked files',
      stamp: 'SEALED',
      detail: 'External room sharing excludes privilege-marked records.',
      statuteOrBasis: 'product-notices.md A7',
      fixRoute: '/rooms/',
      fixLabel: 'Review rooms',
    });
  }

  const counts: Record<DiligenceStamp, number> = { SEALED: 0, GAP: 0, CLOCK: 0, EXPOSED: 0 };
  for (const item of items) counts[item.stamp] += 1;

  const points = items.reduce((acc, item) => {
    if (item.stamp === 'SEALED') return acc + 1;
    if (item.stamp === 'CLOCK') return acc + 0.5;
    return acc;
  }, 0);
  const readinessPct = Math.round((points / items.length) * 100);

  let headline = 'Ready for Seed investor review.';
  if (counts.EXPOSED > 0) {
    headline = `${counts.EXPOSED} exposed item(s) need attention before a Seed round.`;
  } else if (counts.CLOCK > 0 || counts.GAP > 0) {
    headline = `${counts.SEALED} of ${items.length} Seed diligence checks sealed; ${counts.GAP} gap(s) and ${counts.CLOCK} active clock(s).`;
  }

  return {
    readinessPct,
    headline,
    counts,
    items,
    reviewNotice: AUDIT_REVIEW_NOTICE,
  };
}

/**
 * Runs the Founder-Dispute Stress Test covering ouster, vesting/cause, written consent takeover,
 * IP departure, Legal Hold spoliation, privilege isolation, and Colorado wage/non-compete traps.
 */
export function runFounderDisputeStressTest(snapshot: AtelierSnapshot): FounderDisputeReport {
  const entity = normalizeEntityType(snapshot.profile.entityType);
  const clauses = buildClauseMap(snapshot.clauseDecisions);
  const checklist = snapshot.checklistItems;
  const items: DisputeStressItem[] = [];

  // 1. Ouster & Director / Manager Removal Rule
  const removalChoice = clauses['removal-rule'];
  const hasRemovalCheck = hasChecklistProof(checklist, 'founders.removal-rule-check');
  if (entity === 'delaware-llc' && !removalChoice && !hasRemovalCheck) {
    items.push({
      id: 'fd-removal',
      scenario: 'ouster',
      title: 'Delaware LLC manager removal gap',
      stamp: 'VULNERABLE',
      detail: '6 Del. C. 18-402 sets no default manager removal vote; a silent operating agreement creates deadlock.',
      statuteOrBasis: '6 Del. C. 18-402',
      fixRoute: '/template/',
      fixLabel: 'Complete Removal Rule Check',
      templatePath: 'founders/removal-rule-check.md',
    });
  } else if (!removalChoice && !hasRemovalCheck) {
    items.push({
      id: 'fd-removal',
      scenario: 'ouster',
      title: 'Director, manager, and officer removal clarity',
      stamp: 'WATCH',
      detail: 'Removal votes and notice rules across charter, bylaws, and founders agreement are not yet audited.',
      statuteOrBasis: 'C.R.S. 7-108-108, -303; 8 Del. C. 141(k), 142(b)',
      fixRoute: '/template/',
      fixLabel: 'Run Removal Rule Check',
      templatePath: 'founders/removal-rule-check.md',
    });
  } else {
    items.push({
      id: 'fd-removal',
      scenario: 'ouster',
      title: 'Founder seat removal rule documented',
      stamp: 'ARMORED',
      detail: 'Seat removal thresholds and meeting/notice mechanics are recorded.',
      statuteOrBasis: 'C.R.S. 7-108-108; 8 Del. C. 141(k); 6 Del. C. 18-402',
      fixRoute: '/template/',
      fixLabel: 'Review removal check',
      templatePath: 'founders/removal-rule-check.md',
    });
  }

  // 2. Vesting, Repurchase, & Cause Definitions
  const vestingChoice = clauses['founder-vesting'];
  const hasCauseDefs = hasChecklistProof(checklist, 'founders.cause-and-good-reason-definitions');
  if (vestingChoice === 'no-vesting' || (!vestingChoice && !hasChecklistProof(checklist, 'founders.stock-purchase-agreement'))) {
    items.push({
      id: 'fd-vesting',
      scenario: 'bad-behavior',
      title: 'Unvested repurchase and Cause definitions',
      stamp: 'VULNERABLE',
      detail: 'Without reverse vesting and clear Cause definitions, an ousted or departing founder keeps full shares.',
      statuteOrBasis: 'C.R.S. 7-106-401; 8 Del. C. 160',
      fixRoute: '/template/',
      fixLabel: 'Set vesting and Cause terms',
      templatePath: 'founders/founder-stock-purchase.md',
    });
  } else if (!hasCauseDefs) {
    items.push({
      id: 'fd-vesting',
      scenario: 'bad-behavior',
      title: 'Cause and Good Reason definitions',
      stamp: 'WATCH',
      detail: 'Vesting is logged, but written Cause and Good Reason definitions are not yet matched on the checklist.',
      statuteOrBasis: 'Founders agreement / Stock purchase agreement',
      fixRoute: '/template/',
      fixLabel: 'Review founders agreement',
      templatePath: 'founders/founders-agreement.md',
    });
  } else {
    items.push({
      id: 'fd-vesting',
      scenario: 'bad-behavior',
      title: 'Vesting repurchase and Cause definitions',
      stamp: 'ARMORED',
      detail: 'Repurchase price, vesting schedule, and Cause definitions are documented.',
      statuteOrBasis: 'C.R.S. 7-106-401; 8 Del. C. 160',
      fixRoute: '/template/',
      fixLabel: 'View stock agreement',
      templatePath: 'founders/founder-stock-purchase.md',
    });
  }

  // 3. Takeover, Written Consent & Transfer Lock
  const consentChoice = clauses['co-written-consent'];
  const rofrChoice = clauses['mfn-rofr'];
  if (rofrChoice === 'no-transfer-restrictions') {
    items.push({
      id: 'fd-takeover',
      scenario: 'takeover',
      title: 'Founder share transfers and written consent controls',
      stamp: 'VULNERABLE',
      detail: 'No ROFR/Co-Sale or stock legend leaves founder shares transferable to outside parties during a dispute.',
      statuteOrBasis: 'C.R.S. 7-106-208(2); 8 Del. C. 202(a)',
      fixRoute: '/template/',
      fixLabel: 'Add ROFR and legend',
      templatePath: 'raise/rofr-co-sale-agreement.md',
    });
  } else if (
    (entity === 'colorado-corporation' && !consentChoice) ||
    !rofrChoice
  ) {
    items.push({
      id: 'fd-takeover',
      scenario: 'takeover',
      title: 'Written consent and transfer restriction posture',
      stamp: 'WATCH',
      detail: 'Written consent threshold or ROFR/co-sale posture has not been explicitly logged.',
      statuteOrBasis: 'C.R.S. 7-107-104; 8 Del. C. 228; C.R.S. 7-106-208',
      fixRoute: '/template/',
      fixLabel: 'Check consent and ROFR clauses',
      templatePath: 'founders/colorado-corporation-articles.md',
    });
  } else {
    items.push({
      id: 'fd-takeover',
      scenario: 'takeover',
      title: 'Written consent and share transfer controls',
      stamp: 'ARMORED',
      detail: 'Written consent mechanics and transfer restrictions are logged.',
      statuteOrBasis: 'C.R.S. 7-107-104; 8 Del. C. 228; 8 Del. C. 202',
      fixRoute: '/template/',
      fixLabel: 'View governance templates',
      templatePath: 'raise/rofr-co-sale-agreement.md',
    });
  }

  // 4. Legal Hold & Spoliation Shield
  const custodians = snapshot.holdCustodians ?? 0;
  if (snapshot.legalHoldActive === true && custodians > 0) {
    items.push({
      id: 'fd-hold',
      scenario: 'spoliation',
      title: 'Legal Hold and custodian preservation',
      stamp: 'ARMORED',
      detail: `Legal Hold active with ${custodians} custodian(s) preserving ESI and communications.`,
      statuteOrBasis: 'Fed. R. Civ. P. 37(e); Del. Ct. Ch. R. 37(e); 18 U.S.C. 1519',
      fixRoute: '/hold/',
      fixLabel: 'Manage Legal Hold',
    });
  } else if (snapshot.legalHoldActive === true && custodians === 0) {
    items.push({
      id: 'fd-hold',
      scenario: 'spoliation',
      title: 'Legal Hold custodian list empty',
      stamp: 'VULNERABLE',
      detail: 'Legal Hold is active, but zero custodians are assigned to preserve records.',
      statuteOrBasis: 'Del. Ct. Ch. R. 37(e); Fed. R. Civ. P. 37(e)',
      fixRoute: '/hold/',
      fixLabel: 'Assign hold custodians',
    });
  } else {
    items.push({
      id: 'fd-hold',
      scenario: 'spoliation',
      title: 'Legal Hold readiness',
      stamp: 'WATCH',
      detail: 'Legal Hold is inactive; activate immediately if a founder or investor dispute is reasonably anticipated.',
      statuteOrBasis: 'Del. Ct. Ch. R. 37(e); 18 U.S.C. 1519',
      fixRoute: '/hold/',
      fixLabel: 'Open Legal Hold',
    });
  }

  // 5. Litigation Room & Privilege Isolation
  const hasCaseRoom = snapshot.rooms.some((r) => r.kind === 'case');
  const leakedPrivilege = snapshot.rooms.some((r) => r.externalShared === true && r.privilegedIsolated === false);
  if (leakedPrivilege) {
    items.push({
      id: 'fd-litigation',
      scenario: 'bad-behavior',
      title: 'Privilege-marked communications isolation',
      stamp: 'VULNERABLE',
      detail: 'Privilege-marked records are exposed to an external room, risking privilege waiver.',
      statuteOrBasis: 'product-notices.md A7',
      fixRoute: '/litigation/',
      fixLabel: 'Open litigation controls',
    });
  } else if (!hasCaseRoom) {
    items.push({
      id: 'fd-litigation',
      scenario: 'bad-behavior',
      title: 'Case room and dispute chronology readiness',
      stamp: 'WATCH',
      detail: 'No dedicated dispute case room staged yet; confirm zero-retention and privilege rules before dispute intake.',
      statuteOrBasis: 'product-notices.md A7; C.R.C.P. 37',
      fixRoute: '/litigation/',
      fixLabel: 'Stage litigation room',
    });
  } else {
    items.push({
      id: 'fd-litigation',
      scenario: 'bad-behavior',
      title: 'Case room and privilege separation',
      stamp: 'ARMORED',
      detail: 'Dedicated case room is staged with privilege isolation enforced.',
      statuteOrBasis: 'product-notices.md A7',
      fixRoute: '/litigation/',
      fixLabel: 'Open litigation room',
    });
  }

  // 6. Colorado Wage Act & Non-Compete Exposure
  const nonCompeteChoice = clauses['co-noncompete'];
  const hasWageCheck = hasChecklistProof(checklist, 'people.colorado-wage-rules');
  if (nonCompeteChoice === 'out-of-state-noncompete') {
    items.push({
      id: 'fd-wage-noncompete',
      scenario: 'compliance',
      title: 'Colorado Wage Act and non-compete counterclaims',
      stamp: 'VULNERABLE',
      detail: 'Void non-compete under C.R.S. 8-2-113 adds $5,000/worker penalty exposure in a founder separation.',
      statuteOrBasis: 'C.R.S. 8-2-113; C.R.S. 8-4-109 (final pay due at once on discharge)',
      fixRoute: '/template/',
      fixLabel: 'Remove void non-compete',
      templatePath: 'founders/advisor-agreement.md',
    });
  } else if (!hasWageCheck || !nonCompeteChoice || nonCompeteChoice === 'qualified-exec-with-notice') {
    items.push({
      id: 'fd-wage-noncompete',
      scenario: 'compliance',
      title: 'Colorado Wage Act final-pay and 25%-owner liability check',
      stamp: 'WATCH',
      detail: 'Under C.R.S. 8-4-101, 25% owners can be personally liable as employers; verify wage and notice rules before discharge.',
      statuteOrBasis: 'C.R.S. 8-4-101(6), 8-4-109; C.R.S. 8-2-113',
      fixRoute: '/litigation/',
      fixLabel: 'Review dispute checklist',
    });
  } else {
    items.push({
      id: 'fd-wage-noncompete',
      scenario: 'compliance',
      title: 'Colorado Wage Act and restrictive covenant posture',
      stamp: 'ARMORED',
      detail: 'Colorado restrictive covenant limits and wage separation rules are documented.',
      statuteOrBasis: 'C.R.S. 8-2-113; C.R.S. 8-4-109',
      fixRoute: '/litigation/',
      fixLabel: 'View litigation room',
    });
  }

  const counts: Record<DisputeStamp, number> = { ARMORED: 0, WATCH: 0, VULNERABLE: 0 };
  for (const item of items) counts[item.stamp] += 1;

  const points = items.reduce((acc, item) => {
    if (item.stamp === 'ARMORED') return acc + 1;
    if (item.stamp === 'WATCH') return acc + 0.5;
    return acc;
  }, 0);
  const resiliencePct = Math.round((points / items.length) * 100);

  let headline = 'Dispute posture is armored across formation, hold, and privilege checks.';
  if (counts.VULNERABLE > 0) {
    headline = `${counts.VULNERABLE} vulnerable exposure(s) found under founder-dispute simulation.`;
  } else if (counts.WATCH > 0) {
    headline = `${counts.ARMORED} of ${items.length} dispute checks armored; ${counts.WATCH} on watch.`;
  }

  return {
    resiliencePct,
    headline,
    counts,
    items,
    reviewNotice: AUDIT_REVIEW_NOTICE,
  };
}
