/* exported UmCall, PbEncode, PbDecode */

'use strict';

/**
 * Minimal protobuf support for Steam's `/um/` endpoints.
 * Field numbers come from SteamDatabase/Protobufs `webui/service_*.proto`.
 */

/**
 * @param {number[]} out
 * @param {bigint} value
 */
function PbWriteVarint( out, value )
{
	while( value > 0x7Fn )
	{
		out.push( Number( value & 0x7Fn ) | 0x80 );
		value >>= 7n;
	}

	out.push( Number( value ) );
}

/**
 * @param {[number, 'varint'|'fixed64'|'string', number|bigint|string|boolean][]} fields [field number, type, value]
 * @returns {Uint8Array}
 */
function PbEncode( fields )
{
	/** @type {number[]} */
	const out = [];

	for( const [ field, type, value ] of fields )
	{
		if( type === 'varint' )
		{
			PbWriteVarint( out, BigInt( field << 3 ) );
			PbWriteVarint( out, BigInt( value ) );
		}
		else if( type === 'fixed64' )
		{
			PbWriteVarint( out, BigInt( ( field << 3 ) | 1 ) );

			let v = BigInt( value );

			for( let i = 0; i < 8; i++ )
			{
				out.push( Number( v & 0xFFn ) );
				v >>= 8n;
			}
		}
		else
		{
			const bytes = new TextEncoder().encode( String( value ) );
			PbWriteVarint( out, BigInt( ( field << 3 ) | 2 ) );
			PbWriteVarint( out, BigInt( bytes.length ) );
			out.push( ...bytes );
		}
	}

	return new Uint8Array( out );
}

/**
 * Decodes one message level. Varints become numbers, fixed64 become decimal strings
 * (steamids exceed 2^53), length-delimited fields stay as bytes for the caller to decode.
 * @param {Uint8Array} bytes
 * @returns {Map<number, (number|string|Uint8Array)[]>}
 */
function PbDecode( bytes )
{
	/** @type {Map<number, (number|string|Uint8Array)[]>} */
	const fields = new Map();
	const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
	let pos = 0;

	const readVarint = () =>
	{
		let result = 0n;
		let shift = 0n;

		while( true )
		{
			if( pos >= bytes.length )
			{
				throw new Error( 'Truncated protobuf' );
			}

			const b = bytes[ pos++ ];
			result |= BigInt( b & 0x7F ) << shift;

			if( ( b & 0x80 ) === 0 )
			{
				return result;
			}

			shift += 7n;
		}
	};

	while( pos < bytes.length )
	{
		const tag = Number( readVarint() );
		const field = tag >>> 3;
		const wire = tag & 7;
		/** @type {number|string|Uint8Array} */
		let value;

		if( wire === 0 )
		{
			value = Number( readVarint() );
		}
		else if( wire === 1 )
		{
			value = view.getBigUint64( pos, true ).toString();
			pos += 8;
		}
		else if( wire === 2 )
		{
			const length = Number( readVarint() );

			if( pos + length > bytes.length )
			{
				throw new Error( 'Truncated protobuf' );
			}

			value = bytes.subarray( pos, pos + length );
			pos += length;
		}
		else if( wire === 5 )
		{
			value = view.getUint32( pos, true );
			pos += 4;
		}
		else
		{
			throw new Error( `Unsupported protobuf wire type ${wire}` );
		}

		const list = fields.get( field );

		if( list )
		{
			list.push( value );
		}
		else
		{
			fields.set( field, [ value ] );
		}
	}

	return fields;
}

/**
 * Must run in a content script on the same Steam host, a foreign Origin gets a 401.
 * @param {string} service
 * @param {string} method
 * @param {Uint8Array} request
 * @param {boolean} isPost false for bConstMethod methods (GET), true for the rest
 * @returns {Promise<Uint8Array>}
 */
async function UmCall( service, method, request, isPost )
{
	let url = `${location.origin}/um/${service}/${method}`;
	/** @type {RequestInit} */
	const init = { credentials: 'include' };

	if( isPost )
	{
		init.method = 'POST';
		init.headers = { 'Content-Type': 'application/octet-stream' };
		init.body = /** @type {BodyInit} */ ( request );
	}
	else
	{
		url += `?input_protobuf_encoded=${encodeURIComponent( btoa( String.fromCharCode( ...request ) ) )}`;
	}

	const response = await fetch( url, init );

	if( !response.ok )
	{
		throw new Error( `HTTP ${response.status}` );
	}

	const eresult = response.headers.get( 'X-eresult' );

	if( eresult !== '1' )
	{
		throw new Error( `EResult ${eresult}` );
	}

	// Firefox hands content scripts a wrapped buffer: DataView and subarray on it throw "Permission denied
	// to access property constructor". Copy it into a local array so the decoder never touches the wrapper.
	const buffer = await response.arrayBuffer();
	const wrapped = new Uint8Array( buffer, 0, buffer.byteLength );
	const bytes = new Uint8Array( wrapped.length );

	for( let i = 0; i < wrapped.length; i++ )
	{
		bytes[ i ] = wrapped[ i ];
	}

	return bytes;
}
