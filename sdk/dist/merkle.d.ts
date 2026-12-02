type Hex = string;
/** Generic RFC 9162 leaf hash. Apostille leaves (receipt.leafOf) already carry the 0x00 prefix, so they go into the tree as they are. */
export declare function leafHash(leaf: Uint8Array): Promise<Uint8Array>;
export declare function nodeHash(left: Uint8Array, right: Uint8Array): Promise<Uint8Array>;
/** RFC 9162 §2.1.1 MTH over already-hashed leaves. */
export declare function merkleRoot(leafHashes: Uint8Array[]): Promise<Uint8Array>;
/** RFC 9162 §2.1.3.1 PATH(m, D[n]) over already-hashed leaves. */
export declare function inclusionPath(index: number, leafHashes: Uint8Array[]): Promise<Uint8Array[]>;
/** RFC 9162 §2.1.4.1 PROOF(m, D[n]) over already-hashed leaves: the consistency proof from size m to size n. */
export declare function consistencyProof(m: number, leafHashes: Uint8Array[]): Promise<Uint8Array[]>;
/** RFC 9162 §2.1.3.2: verify an audit path. */
export declare function verifyInclusion(args: {
    leafHash: Uint8Array | Hex;
    index: number;
    treeSize: number;
    path: (Uint8Array | Hex)[];
    rootHash: Uint8Array | Hex;
}): Promise<boolean>;
/** RFC 9162 §2.1.4.2: verify a consistency proof between two tree sizes. */
export declare function verifyConsistency(args: {
    size1: number;
    size2: number;
    root1: Uint8Array | Hex;
    root2: Uint8Array | Hex;
    proof: (Uint8Array | Hex)[];
}): Promise<boolean>;
export {};
