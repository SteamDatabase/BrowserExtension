declare function PbEncode(fields: [number, 'varint' | 'fixed64' | 'string', number | bigint | string | boolean][]): Uint8Array;
declare function PbDecode(bytes: Uint8Array): Map<number, (number | string | Uint8Array)[]>;
declare function UmCall(service: string, method: string, request: Uint8Array, isPost: boolean): Promise<Uint8Array>;
