'use strict';

// The background worker can't call /um/ (foreign Origin gets a 401), so the store page fetches
// the family library and hands it to the background worker, which serves it to steamdb.info.
GetOption( { 'steamdb-highlight': true, 'steamdb-highlight-family': true }, ( items ) =>
{
	if( !items[ 'steamdb-highlight' ] || !items[ 'steamdb-highlight-family' ] )
	{
		return;
	}

	SendMessageToBackgroundScript( { contentScriptQuery: 'FamilyDataIsStale' }, ( state ) =>
	{
		if( !state || !state.data )
		{
			return;
		}

		UmCall( 'FamilyGroups', 'GetSharedLibraryApps', PbEncode( [
			[ 1, 'fixed64', 0 ], // family_groupid is ignored
			[ 2, 'varint', 1 ], // include_own: returns owned apps and apps from the family
			[ 3, 'varint', 1 ], // include_excluded
			[ 7, 'varint', 1 ], // include_non_games
		] ), false )
			.then( ( bytes ) =>
			{
				const response = PbDecode( bytes );
				const ownerSteamId = /** @type {string} */ ( response.get( 2 )?.[ 0 ] );
				const apps = /** @type {Uint8Array[]} */ ( response.get( 1 ) ?? [] );

				if( !ownerSteamId )
				{
					throw new Error( 'Is Steam okay?' );
				}

				/** @type {number[]} */
				const shared = [];
				/** @type {number[]} */
				const owned = [];

				for( const appBytes of apps )
				{
					const app = PbDecode( appBytes );
					const appid = /** @type {number} */ ( app.get( 1 )?.[ 0 ] );
					const owners = app.get( 2 ) ?? [];

					if( owners.includes( ownerSteamId ) )
					{
						owned.push( appid );
					}
					else if( !app.get( 10 )?.[ 0 ] ) // exclude_reason === 0
					{
						shared.push( appid );
					}
				}

				SendMessageToBackgroundScript( {
					contentScriptQuery: 'SetSteamUserFamilyData',
					data: { rgFamilySharedApps: shared, rgOwnedApps: owned },
				}, () =>
				{
					// nothing to do
				} );
			} )
			.catch( ( error ) =>
			{
				WriteLog( 'Failed to load family library', error );
			} );
	} );
} );
