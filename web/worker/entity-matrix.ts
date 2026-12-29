// SPDX-License-Identifier: Apache-2.0
// Re-exports the Colorado vs Delaware entity-choice matrix from @colorado-startups/startup-legal-templates
// (pinned in product.lock). The entity_matrix kit's reference lists the same statutes per factor;
// entity-matrix.test.ts keeps the two equal. Research support: no cell recommends a form.
export {
  ENTITY_FORMS,
  ENTITY_MATRIX,
  matrixCites,
  resolveMatrix,
  type EntityForm,
  type MatrixCell,
  type MatrixFactor,
  type MatrixLaw,
  type ResolvedCite,
  type ResolvedMatrix,
} from '@colorado-startups/startup-legal-templates/entity-matrix';
