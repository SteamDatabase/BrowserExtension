'use strict';

// Fix Valve's bug where empty queue banner has wrong height and it hides text
/** @type {HTMLElement} */
const emptyQueue = document.querySelector( '.discover_queue_empty' );

if( emptyQueue )
{
	emptyQueue.style.height = 'auto';
}

const applicationConfigElement = document.getElementById( 'application_config' );

if( !applicationConfigElement )
{
	throw new Error( 'Failed to find application_config' );
}

const applicationConfig = JSON.parse( applicationConfigElement.dataset.config );

if( !applicationConfig )
{
	throw new Error( 'Failed to get application_config' );
}

/** @type {HTMLElement} */
let exploreButton;
/** @type {HTMLElement} */
let exploreStatus;

CreateExploreContainer();

function CreateExploreContainer()
{
	const buttonContainer = document.createElement( 'div' );
	buttonContainer.className = 'steamdb_cheat_queue discovery_queue_customize_ctn';

	exploreButton = document.createElement( 'div' );
	exploreButton.className = 'btnv6_blue_hoverfade btn_medium';
	const span = document.createElement( 'span' );
	span.textContent = _t( 'explore_auto_discover' );
	exploreButton.append( span );
	buttonContainer.append( exploreButton );

	exploreStatus = document.createElement( 'div' );
	exploreStatus.className = 'steamdb_cheat_queue_text';
	exploreStatus.textContent = _t( 'explore_auto_discover_description' );
	buttonContainer.append( exploreStatus );

	const image = document.createElement( 'img' );
	image.src = GetLocalResource( 'icons/white.svg' );
	image.width = 32;
	image.height = 32;
	buttonContainer.append( image );

	const container = document.querySelector( '.discovery_queue_customize_ctn' );
	container.parentNode.insertBefore( buttonContainer, container );

	exploreButton.addEventListener( 'click', ( ) =>
	{
		if( exploreButton.classList.contains( 'btn_disabled' ) )
		{
			return;
		}

		StartViewTransition( () =>
		{
			exploreStatus.textContent = _t( 'explore_generating' );
			exploreButton.classList.add( 'btn_disabled' );
			GenerateQueue();
		} );
	}, false );
}

function GenerateQueue( generateFails = 0 )
{
	const valveQueueEl = document.getElementById( 'discovery_queue_ctn' );

	if( valveQueueEl )
	{
		valveQueueEl.style.display = 'none';
	}

	if( emptyQueue )
	{
		emptyQueue.style.display = 'block';
	}

	UmCall( 'Store', 'GetDiscoveryQueue', PbEncode( [
		[ 1, 'varint', 0 ], // queue_type: k_EStoreDiscoveryQueueTypeNew
		[ 2, 'string', applicationConfig.COUNTRY || 'US' ],
		[ 3, 'varint', 1 ], // rebuild_queue
		[ 8, 'varint', 1 ], // ignore_user_preferences
	] ), false )
		.then( ( data ) =>
		{
			const appids = /** @type {number[]} */ ( PbDecode( data ).get( 1 ) ?? [] );

			if( appids.length === 0 )
			{
				throw new Error( 'Unexpected response' );
			}

			let done = 0;
			let fails = 0;

			const requestDone = () =>
			{
				fails--;

				if( ++done === appids.length )
				{
					exploreButton.classList.remove( 'btn_disabled' );
					exploreStatus.textContent = _t( 'explore_finished' );
				}
				else
				{
					exploreStatus.textContent = _t( 'explore_exploring', [ String( done ), String( appids.length ) ] );

					requestNextInQueue( done );
				}
			};

			/**
			 * @param {any} error
			 */
			const requestFail = ( error ) =>
			{
				WriteLog( 'Failed to clear queue item', error );

				if( ++fails >= 10 )
				{
					exploreButton.classList.remove( 'btn_disabled' );
					exploreStatus.textContent = _t( 'explore_failed_to_clear_too_many' );
					return;
				}

				setTimeout( () =>
				{
					requestNextInQueue( done );
				}, RandomInt( 5000, 10000 ) );
			};

			/**
			 * @param {number} index
			 */
			const requestNextInQueue = ( index ) =>
			{
				UmCall( 'Store', 'SkipDiscoveryQueueItem', PbEncode( [
					[ 1, 'varint', 0 ], // queue_type
					[ 2, 'varint', appids[ index ] ],
				] ), true )
					.then( requestDone )
					.catch( requestFail );
			};

			requestNextInQueue( 0 );
		} )
		.catch( ( error ) =>
		{
			WriteLog( 'Failed to get discovery queue', error );

			if( ++generateFails >= 20 )
			{
				exploreButton.classList.remove( 'btn_disabled' );
				exploreStatus.textContent = _t( 'explore_failed_to_clear_too_many' );
				return;
			}

			exploreStatus.textContent = `${_t( 'explore_generating' )} (#${generateFails})`;

			setTimeout( () =>
			{
				GenerateQueue( generateFails );
			}, RandomInt( 5000, 10000 * generateFails ) );
		} );
}

/**
 * @param {number} min
 * @param {number} max
 */
function RandomInt( min, max )
{
	return Math.floor( Math.random() * ( max - min + 1 ) + min );
}

/**
 * @param {ViewTransitionUpdateCallback} callback
 */
function StartViewTransition( callback )
{
	if( document.startViewTransition )
	{
		document.startViewTransition( () =>
		{
			try
			{
				callback();
			}
			catch( e )
			{
				console.error( e );
			}
		} );
	}
	else
	{
		callback();
	}
}
