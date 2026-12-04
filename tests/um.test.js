'use strict';

const assert = require( 'node:assert/strict' );
const fs = require( 'node:fs' );
const path = require( 'node:path' );
const test = require( 'node:test' );
const vm = require( 'node:vm' );

/**
 * um.js is a browser content script, so load it into a context with a stubbed fetch.
 * @param {(url: string, init: any) => any} [fetchStub]
 */
function LoadUm( fetchStub )
{
	const context = {
		TextEncoder,
		DataView,
		Uint8Array,
		BigInt,
		Map,
		Error,
		btoa,
		encodeURIComponent,
		location: { origin: 'https://store.steampowered.com' },
		fetch: fetchStub,
	};

	vm.createContext( context );
	vm.runInContext(
		fs.readFileSync( path.join( __dirname, '..', 'scripts', 'um.js' ), 'utf8' ) + '\nthis.exports = { PbEncode, PbDecode, UmCall };',
		context,
	);

	return context.exports;
}

/**
 * @param {number} status
 * @param {string|null} eresult
 * @param {number[]} body
 */
function FakeResponse( status, eresult, body )
{
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: ( /** @type {string} */ name ) => name === 'X-eresult' ? eresult : null },
		arrayBuffer: () => Promise.resolve( new Uint8Array( body ).buffer ),
	};
}

test( 'PbEncode and PbDecode round trip', () =>
{
	const { PbEncode, PbDecode } = LoadUm();
	const steamid = '76561198000000000';
	const bigSteamid = '18446744073709551615'; // max fixed64, exceeds Number.MAX_SAFE_INTEGER
	const decoded = PbDecode( PbEncode( [
		[ 1, 'fixed64', steamid ],
		[ 2, 'varint', true ],
		[ 3, 'varint', 300 ],
		[ 4, 'fixed64', bigSteamid ],
		[ 5, 'string', 'US' ],
	] ) );

	assert.deepEqual( [ ...decoded.keys() ], [ 1, 2, 3, 4, 5 ] );
	assert.equal( decoded.get( 1 )[ 0 ], steamid );
	assert.equal( decoded.get( 2 )[ 0 ], 1 );
	assert.equal( decoded.get( 3 )[ 0 ], 300 );
	assert.equal( decoded.get( 4 )[ 0 ], bigSteamid );
	assert.equal( new TextDecoder().decode( decoded.get( 5 )[ 0 ] ), 'US' );
} );

test( 'PbDecode collects repeated fields and nested messages', () =>
{
	const { PbEncode, PbDecode } = LoadUm();
	// Same shape as GetSharedLibraryApps: repeated apps (field 1), each a nested message
	const app = ( /** @type {number} */ appid ) =>
	{
		const inner = PbEncode( [ [ 1, 'varint', appid ], [ 2, 'fixed64', '76561198000000000' ] ] );
		return [ 0x0A, inner.length, ...inner ];
	};
	const decoded = PbDecode( new Uint8Array( [ ...app( 10 ), ...app( 20 ) ] ) );
	const apps = Array.from( decoded.get( 1 ), ( /** @type {Uint8Array} */ bytes ) => PbDecode( bytes ) );

	assert.equal( apps.length, 2 );
	assert.deepEqual( Array.from( apps, ( a ) => a.get( 1 )[ 0 ] ), [ 10, 20 ] );
	assert.equal( apps[ 0 ].get( 2 )[ 0 ], '76561198000000000' );
} );

test( 'PbDecode rejects truncated input and unsupported wire types', () =>
{
	const { PbDecode } = LoadUm();

	assert.throws( () => PbDecode( new Uint8Array( [ 0x0A, 5, 1, 2 ] ) ), /Truncated/ ); // length runs past the end
	assert.throws( () => PbDecode( new Uint8Array( [ 0x08 ] ) ), /Truncated/ ); // varint with no value
	assert.throws( () => PbDecode( new Uint8Array( [ 0x0B ] ) ), /wire type/ ); // group
} );

test( 'UmCall sends GET with a base64 protobuf for const methods', async() =>
{
	/** @type {any[]} */
	const calls = [];
	const { PbEncode, UmCall } = LoadUm( ( url, init ) =>
	{
		calls.push( { url, init } );
		return Promise.resolve( FakeResponse( 200, '1', [ 1, 2, 3 ] ) );
	} );
	const request = PbEncode( [ [ 2, 'varint', 1 ] ] );
	const response = await UmCall( 'FamilyGroups', 'GetSharedLibraryApps', request, false );

	assert.deepEqual( [ ...response ], [ 1, 2, 3 ] );
	assert.equal(
		calls[ 0 ].url,
		`https://store.steampowered.com/um/FamilyGroups/GetSharedLibraryApps?input_protobuf_encoded=${encodeURIComponent( Buffer.from( request ).toString( 'base64' ) )}`,
	);
	assert.equal( calls[ 0 ].init.credentials, 'include' );
	assert.equal( calls[ 0 ].init.method, undefined );
} );

test( 'UmCall sends the raw protobuf body with POST for other methods', async() =>
{
	/** @type {any[]} */
	const calls = [];
	const { PbEncode, UmCall } = LoadUm( ( url, init ) =>
	{
		calls.push( { url, init } );
		return Promise.resolve( FakeResponse( 200, '1', [] ) );
	} );
	const request = PbEncode( [ [ 2, 'varint', 440 ] ] );
	await UmCall( 'Store', 'SkipDiscoveryQueueItem', request, true );

	assert.equal( calls[ 0 ].url, 'https://store.steampowered.com/um/Store/SkipDiscoveryQueueItem' );
	assert.equal( calls[ 0 ].init.method, 'POST' );
	assert.equal( calls[ 0 ].init.headers[ 'Content-Type' ], 'application/octet-stream' );
	assert.equal( calls[ 0 ].init.body, request );
} );

test( 'UmCall throws on HTTP errors and on a non-success X-eresult', async() =>
{
	const empty = new Uint8Array( 0 );

	await assert.rejects( LoadUm( () => Promise.resolve( FakeResponse( 401, null, [] ) ) ).UmCall( 'Store', 'X', empty, false ), /HTTP 401/ );
	await assert.rejects( LoadUm( () => Promise.resolve( FakeResponse( 200, '21', [] ) ) ).UmCall( 'Store', 'X', empty, false ), /EResult 21/ );
	await assert.rejects( LoadUm( () => Promise.resolve( FakeResponse( 200, null, [] ) ) ).UmCall( 'Store', 'X', empty, false ), /EResult null/ );
} );
