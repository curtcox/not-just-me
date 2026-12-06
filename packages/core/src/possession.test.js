import { describe, expect, it } from 'vitest';
import { dealVerifiable, commitmentsToJson } from './vss.js';
import { effectiveTree } from './procedure.js';
import { proveShare, verifyPossession } from './possession.js';

const tree = effectiveTree({ format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: [{ person: 'a' }, { person: 'b' }, { person: 'c' }] } });

describe('possession proofs', () => {
  it('proves a holder can open its share, for one request and leaf only', () => {
    const { shares, commitments } = dealVerifiable(tree, 12345n);
    const json = commitmentsToJson(commitments);
    const path = 'r.1.0';
    const proof = proveShare({ commitments: json, path, share: shares.get(path), digest: 'd1' });
    expect(verifyPossession({ commitments: json, path, digest: 'd1', proof })).toBe(true);
    expect(verifyPossession({ commitments: json, path, digest: 'd2', proof })).toBe(false);
    expect(verifyPossession({ commitments: json, path: 'r.1.1', digest: 'd1', proof })).toBe(false);
  });
  it('fails without the share', () => {
    const { shares, commitments } = dealVerifiable(tree, 9n);
    const json = commitmentsToJson(commitments);
    const proof = proveShare({ commitments: json, path: 'r.1.0', share: shares.get('r.1.0') + 1n, digest: 'd' });
    expect(verifyPossession({ commitments: json, path: 'r.1.0', digest: 'd', proof })).toBe(false);
    expect(verifyPossession({ commitments: json, path: 'r.1.0', digest: 'd', proof: { r: 'zz', z: '1' } })).toBe(false);
  });
});
