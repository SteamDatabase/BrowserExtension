'use strict';

( ( () =>
{
	/** @type {Record<string, {packageid: number, owned: boolean}>} */
	const giftCache = {}; // TODO: Store this in indexeddb

	const scriptHook = document.getElementById( 'steamdb_inventory_hook' );
	const homepage = scriptHook.dataset.homepage;
	const logoSrc = scriptHook.dataset.logo;
	const optionsUrl = scriptHook.dataset.optionsUrl;
	const language = scriptHook.dataset.language;
	const i18n = JSON.parse( scriptHook.dataset.i18n );
	const options = JSON.parse( scriptHook.dataset.options );

	const hasLinksEnabled = options[ 'link-inventory' ];
	// Valve replaced the sell dialog with a React one, the no reload hook depends on the old one
	const hasSellDialog = !!window.SellItemDialog;
	let hasQuickSellEnabled = options[ 'enhancement-inventory-quick-sell' ] && window.g_bViewingOwnProfile && window.g_bMarketAllowed;
	let quickSellHeight = Number.parseInt( getComputedStyle( document.body ).getPropertyValue( '--steamdb-quick-sell-height' ), 10 ) || 0;

	/** @type {AbortController | null} */
	let currentAbortController = null;

	const dummySellEvent = {
		stop: () =>
		{
			// empty
		},
	};

	/**
	 * @template T
	 * @param {() => T} find
	 * @param {number} [timeout]
	 * @returns {Promise<T|null>}
	 */
	const WaitFor = ( find, timeout = 5000 ) => new Promise( ( resolve ) =>
	{
		const start = Date.now();

		const check = () =>
		{
			const result = find();

			if( result )
			{
				resolve( result );
			}
			else if( Date.now() - start > timeout )
			{
				resolve( null );
			}
			else
			{
				setTimeout( check, 50 );
			}
		};

		check();
	} );

	/**
	 * Drives Valve's React sell dialog by clicking through it, as it has no global to call.
	 * Its class names are hashed, so find everything by structure.
	 * @param {number} priceInCents
	 */
	const QuickSellWithNewDialog = async( priceInCents ) =>
	{
		const info = [ ...document.querySelectorAll( '[id^="iteminfo"]' ) ].find( ( e ) => /** @type {HTMLElement} */ ( e ).offsetParent );
		// The sell button is the only button in the block that follows the market link
		const sellButton = info?.querySelector( 'a[href*="/market/listings/"]' )?.nextElementSibling?.querySelector( 'button' );

		if( !sellButton )
		{
			console.warn( '[SteamDB] Could not find the sell button' );
			return;
		}

		sellButton.click();

		const form = await WaitFor( () => document.querySelector( 'dialog[open] form' ) );
		/** @type {HTMLInputElement|null|undefined} */
		const inputBuyer = form?.querySelector( 'input[type="text"]' );

		if( !form || !inputBuyer )
		{
			console.warn( '[SteamDB] Could not find the sell dialog' );
			return;
		}

		// The dialog fills in the current market price by itself and would overwrite ours, so let it finish first
		await WaitFor( () => inputBuyer.value, 1500 );

		// React ignores a plain value assignment, it only reads the value through the native setter
		Object.getOwnPropertyDescriptor( HTMLInputElement.prototype, 'value' ).set.call( inputBuyer, ( priceInCents / 100.0 ).toString() );
		inputBuyer.dispatchEvent( new Event( 'input', { bubbles: true } ) );

		if( !options[ 'enhancement-inventory-quick-sell-auto' ] )
		{
			return;
		}

		const ssa = form.querySelector( '[role="checkbox"]' );

		if( ssa && ssa.getAttribute( 'aria-checked' ) !== 'true' )
		{
			/** @type {HTMLElement} */ ( ssa ).click();

			// Continue checks the form state, so it must see the tick (it shows an error otherwise)
			await WaitFor( () => ssa.getAttribute( 'aria-checked' ) === 'true', 1500 );
			await new Promise( ( resolve ) =>
			{
				setTimeout( resolve, 150 );
			} );
		}

		// First step is "Continue", the second one has a "Back" button next to the final one
		/** @type {HTMLButtonElement|null} */
		const continueButton = form.querySelector( 'button[type="submit"]' );
		continueButton?.click();

		/** @type {HTMLButtonElement|null} */
		const confirmButton = await WaitFor( () =>
		{
			const dialogForm = document.querySelector( 'dialog[open] form' );

			return dialogForm?.querySelector( 'button[type="button"]' ) ? dialogForm.querySelector( 'button[type="submit"]' ) : null;
		} );

		if( !confirmButton )
		{
			console.warn( '[SteamDB] Could not find the sell confirmation' );
			return;
		}

		confirmButton.click();
	};

	/**
	 * @this {HTMLAnchorElement}
	 */
	const OnQuickSellButtonClick = function( )
	{
		if( !window.SellItemDialog )
		{
			QuickSellWithNewDialog( Number.parseFloat( this.dataset.price ) );
			return;
		}

		window.SellCurrentSelection();

		/** @type {HTMLInputElement} */
		const inputBuyer = document.querySelector( '#market_sell_buyercurrency_input' );
		inputBuyer.value = ( Number.parseFloat( this.dataset.price ) / 100.0 ).toString();
		inputBuyer.dispatchEvent( new Event( 'keyup', { bubbles: true } ) );

		/** @type {HTMLInputElement} */
		const inputSeller = document.querySelector( '#market_sell_currency_input' );
		inputSeller.dispatchEvent( new Event( 'keyup', { bubbles: true } ) );

		if( options[ 'enhancement-inventory-quick-sell-auto' ] )
		{
			// SSA must be accepted before OnAccept call, as it has a check for it
			/** @type {HTMLInputElement} */
			const ssa = document.querySelector( '#market_sell_dialog_accept_ssa' );
			ssa.checked = true;

			window.SellItemDialog.OnAccept( dummySellEvent );
			window.SellItemDialog.OnConfirmationAccept( dummySellEvent );
		}
	};

	const currencyCode = window.GetCurrencyCode( window.g_rgWalletInfo.wallet_currency );
	const numberFormatter = new Intl.NumberFormat( language );

	/**
	 * @param {number} valueInCents
	 */
	const FormatCurrency = ( valueInCents ) =>
		window.v_currencyformat( valueInCents, currencyCode, window.g_rgWalletInfo.wallet_country );

	/**
	 * @param {HTMLElement} target
	 * @param {string} template
	 * @param {string} count
	 * @param {string} price
	 */
	const RenderPromotedSummary = ( target, template, count, price ) =>
	{
		target.innerHTML = template
			.replace( '%count%', `<span class="steamdb_orders_header_promote">${count}</span>` )
			.replace( '%price%', `<span class="steamdb_orders_header_promote">${price}</span>` );
	};

	if( hasSellDialog && options[ 'enhancement-inventory-no-sell-reload' ] )
	{
		let nextRefreshCausedBySell = false;
		const originalOnSuccess = window.SellItemDialog.OnSuccess;
		const originalReloadInventory = window.CUserYou.prototype.ReloadInventory;

		/**
		 * @param {any} transport
		 */
		window.SellItemDialog.OnSuccess = function( transport )
		{
			nextRefreshCausedBySell = true;

			let className = 'listed';

			if( transport.responseJSON.requires_confirmation )
			{
				className = transport.responseJSON.needs_mobile_confirmation ? 'mobile' : 'email';

				transport.responseJSON.requires_confirmation = false;
			}

			window.g_ActiveInventory.selectedItem.element.classList.add( 'steamdb_confirm_' + className );

			return originalOnSuccess.apply( this, arguments );
		};

		window.CUserYou.prototype.ReloadInventory = function( )
		{
			if( nextRefreshCausedBySell )
			{
				nextRefreshCausedBySell = false;

				window.g_ActiveInventory.selectedItem.element.classList.add( 'steamdb_sold' );

				return undefined;
			}

			return originalReloadInventory.apply( this, arguments );
		};
	}

	const originalRenderItemInfo = window.RenderItemInfo;

	/**
	 * @param {string} name
	 * @param {any} description
	 * @param {any} asset
	 */
	window.RenderItemInfo = function SteamDB_RenderItemInfo( name, description, asset )
	{
		/*
		if( !window.g_bViewingOwnProfile )
		{
			window.g_bIsTrading = true; // Hides sell button
			window.g_bMarketAllowed = true; // Has to be set so Valve's code doesn't try to bind a tooltip on non existing sell button
		}
		*/

		const container = document.getElementById( name );
		container.querySelector( 'steamdb-iteminfo-footer' )?.remove();

		const originalReturn = originalRenderItemInfo.apply( this, arguments );

		if( !description )
		{
			return originalReturn;
		}

		try
		{
			RenderItemInfo( container, description, asset );
		}
		catch( e )
		{
			console.error( '[SteamDB] RenderItemInfo error', e );
		}

		return originalReturn;
	};

	/**
	 * @param {HTMLElement} container
	 * @param {any} description
	 * @param {any} asset
	 */
	function RenderItemInfo( container, description, asset )
	{
		if( currentAbortController )
		{
			currentAbortController.abort();
		}

		currentAbortController = new AbortController();
		const abortController = currentAbortController;

		const footer = document.createElement( 'steamdb-iteminfo-footer' );
		footer.hidden = true;

		if( hasLinksEnabled && description.appid === 753 && description.owner_actions )
		{
			let isGift = false;

			for( const action of description.owner_actions )
			{
				const url = new URL( action.link );

				if( url.pathname.startsWith( '/checkout/sendgift/' ) || url.pathname.startsWith( 'UnpackGift(' ) || url.pathname.startsWith( 'UnpackGiftItemReward(' ) )
				{
					isGift = true;
					break;
				}
			}

			if( isGift )
			{
				const element = document.createElement( 'div' );
				element.className = 'steamdb_gift_info';

				footer.append( element );
				footer.hidden = false;

				LoadGiftInformation( element, description.classid, asset.assetid, abortController.signal );
			}
		}

		if( hasQuickSellEnabled && description.marketable && !description.is_currency )
		{
			const element = document.createElement( 'div' );
			element.className = 'steamdb_quicksell';

			footer.append( element );
			footer.hidden = false;

			LoadQuickSellInformation( element, description, asset, abortController.signal );
		}

		if( container.lastChild )
		{
			container.append( footer );
		}
		else
		{
			const observer = new MutationObserver( ( mutations ) =>
			{
				for( const mutation of mutations )
				{
					if( mutation.type === 'childList' && container.lastChild )
					{
						container.append( footer );
						observer.disconnect();
						break;
					}
				}
			} );

			observer.observe( container, {
				childList: true
			} );
		}
	};

	/**
	 * @param {HTMLElement} element
	 * @param {any} description
	 * @param {any} asset
	 * @param {AbortSignal} signal
	 */
	function LoadQuickSellInformation( element, description, asset, signal )
	{
		const bucketId = /* description.market_bucket_group_id || */ description.market_hash_name || description.market_name || description.name;

		const params = new URLSearchParams();
		params.set( 'q', 'Load' );
		params.set( 'qp', JSON.stringify( [ description.appid, bucketId ] ) );

		fetch( '/market/orderbook?' + params.toString(), {
			signal,
			headers: {
				'X-Requested-With': 'SteamDB',
				'X-Valve-Request-Type': 'queryAction',
			},
		} )
			.then( ( response ) =>
			{
				if( response.status === 429 )
				{
					// If user is currently rate limited by Steam market, just disable the buttons
					hasQuickSellEnabled = false;
				}

				if( !response.ok )
				{
					return null;
				}

				return response.json();
			} )
			.then( ( response ) =>
			{
				// Response is wrapped in an extra data object, but fallback to unwrapped response
				response = response?.data?.success ? response.data : response;

				if( !response || !response.success || !response.data )
				{
					return;
				}

				const data = response.data;

				const hoverText = document.createElement( 'div' );
				hoverText.className = 'steamdb_orders_hover_text';
				hoverText.textContent = i18n.inventory_quick_sell_tip;

				const orderHeaderSummaries = document.createElement( 'div' );

				/**
				 * @param {HTMLElement} button
				 */
				const BindSellButton = ( button ) =>
				{
					button.addEventListener( 'click', OnQuickSellButtonClick );

					button.addEventListener( 'pointerenter', function()
					{
						const isSellNow = button.classList.contains( 'steamdb_buy_summary' );
						const str = isSellNow ? i18n.inventory_sell_at : i18n.inventory_list_at;

						const price = Number.parseInt( button.dataset.price, 10 );
						const priceAfterFees = window.GetItemPriceFromTotal( price, window.g_rgWalletInfo );

						hoverText.textContent = str.replace( '%price%', FormatCurrency( price ) );

						const priceAfterFeesElement = document.createElement( 'span' );
						priceAfterFeesElement.textContent = ' → ' + FormatCurrency( priceAfterFees );
						hoverText.append( priceAfterFeesElement );

						hoverText.classList.add( 'steamdb_hover_visible' );
					} );

					button.addEventListener( 'pointerleave', function()
					{
						hoverText.classList.remove( 'steamdb_hover_visible' );
					} );
				};

				if( data.cSellOrders > 0 && data.amtMinSellOrder )
				{
					const sellHeader = document.createElement( 'div' );
					sellHeader.className = 'steamdb_orders_header steamdb_sell_summary';
					RenderPromotedSummary(
						sellHeader,
						i18n.inventory_orders_for_sale,
						numberFormatter.format( data.cSellOrders ),
						FormatCurrency( data.amtMinSellOrder )
					);

					sellHeader.dataset.price = data.amtMinSellOrder.toString();
					BindSellButton( sellHeader );

					orderHeaderSummaries.append( sellHeader );
				}

				if( data.cBuyOrders > 0 && data.amtMaxBuyOrder )
				{
					const buyHeader = document.createElement( 'div' );
					buyHeader.className = 'steamdb_orders_header steamdb_buy_summary';
					RenderPromotedSummary(
						buyHeader,
						i18n.inventory_orders_to_buy,
						numberFormatter.format( data.cBuyOrders ),
						FormatCurrency( data.amtMaxBuyOrder )
					);

					buyHeader.dataset.price = data.amtMaxBuyOrder.toString();
					BindSellButton( buyHeader );

					orderHeaderSummaries.append( buyHeader );
				}

				const orderHeader = document.createElement( 'div' );
				orderHeader.className = 'steamdb_order_header';
				orderHeader.append( orderHeaderSummaries );

				const logoImage = document.createElement( 'img' );
				logoImage.className = 'steamdb_icon';
				logoImage.src = logoSrc;

				const logoUrl = document.createElement( 'a' );
				logoUrl.title = i18n.steamdb_options;
				logoUrl.href = optionsUrl;
				logoUrl.target = '_blank';
				logoUrl.append( logoImage );
				orderHeader.append( logoUrl );

				element.append( orderHeader );

				const hoverTextContainer = document.createElement( 'div' );
				hoverTextContainer.append( hoverText );
				element.append( hoverTextContainer );

				const sellOrders = data.rgCompactSellOrders || [];
				/** @type {HTMLTableRowElement | null} */
				let firstSellRow = null;

				if( sellOrders.length >= 2 )
				{
					const table = document.createElement( 'table' );
					table.className = 'steamdb_orders_table';

					const totalRows = sellOrders.length / 2;
					const hasOverflow = totalRows > 6;
					const visibleRows = hasOverflow ? 5 : totalRows;
					let sumOfVisible = 0;

					for( let i = 0; i < visibleRows; ++i )
					{
						const price = sellOrders[ i * 2 ];
						const quantity = sellOrders[ i * 2 + 1 ];
						sumOfVisible += quantity;

						const row = document.createElement( 'tr' );
						row.classList.add( 'steamdb_order_row_clickable' );
						row.dataset.price = price.toString();

						const priceCell = document.createElement( 'td' );
						priceCell.textContent = FormatCurrency( price );
						row.append( priceCell );

						const quantityCell = document.createElement( 'td' );
						quantityCell.textContent = numberFormatter.format( quantity );
						row.append( quantityCell );

						BindSellButton( row );
						table.append( row );

						if( i === 0 )
						{
							firstSellRow = row;
						}
					}

					if( hasOverflow )
					{
						const cutoffPrice = sellOrders[ visibleRows * 2 ];
						const aggregateQty = ( data.cSellOrders || 0 ) - sumOfVisible;

						const row = document.createElement( 'tr' );
						row.classList.add( 'steamdb_order_row_clickable' );
						row.dataset.price = cutoffPrice.toString();

						const priceCell = document.createElement( 'td' );
						priceCell.textContent = i18n.inventory_orders_or_more.replace( '%price%', FormatCurrency( cutoffPrice ) );
						row.append( priceCell );

						const quantityCell = document.createElement( 'td' );
						quantityCell.textContent = numberFormatter.format( aggregateQty );
						row.append( quantityCell );

						BindSellButton( row );
						table.append( row );
					}

					element.append( table );
				}

				if( firstSellRow && data.amtMinSellOrder )
				{
					const nFloor = Number.parseInt( window.g_rgWalletInfo.wallet_market_minimum ?? 1, 10 );
					const nIncrement = Number.parseInt( window.g_rgWalletInfo.wallet_currency_increment ?? 1, 10 );
					const undercutPrice = data.amtMinSellOrder - nIncrement;

					if( undercutPrice >= ( 3 * nFloor ) && undercutPrice > ( data.amtMaxBuyOrder || 0 ) )
					{
						const row = document.createElement( 'tr' );
						row.classList.add( 'steamdb_order_row_clickable' );
						row.style.fontStyle = 'italic';
						row.dataset.price = undercutPrice.toString();

						const priceCell = document.createElement( 'td' );
						priceCell.textContent = FormatCurrency( undercutPrice );
						row.append( priceCell );

						const quantityCell = document.createElement( 'td' );
						row.append( quantityCell );

						BindSellButton( row );
						firstSellRow.before( row );
					}
				}

				if( description.commodity )
				{
					const multiSellParams = new URLSearchParams();
					multiSellParams.set( 'appid', asset.appid );
					multiSellParams.set( 'contextid', asset.contextid );
					multiSellParams.set( 'items[]', window.GetMarketHashName( description ) );

					const multiSellBtn = document.createElement( 'a' );
					multiSellBtn.className = 'steamdb_multi_sell';
					multiSellBtn.href = `https://steamcommunity.com/market/multisell?${multiSellParams.toString()}`;
					multiSellBtn.textContent = i18n.inventory_sell_multiple;
					element.append( multiSellBtn );
				}

				element.classList.add( 'steamdb_quicksell_visible' );

				const actualHeight = element.offsetHeight;

				if( actualHeight > quickSellHeight )
				{
					quickSellHeight = actualHeight;
					document.body.style.setProperty( '--steamdb-quick-sell-height', `${actualHeight}px` );
				}
			} )
			.catch( ( e ) =>
			{
				if( e.name !== 'AbortError' )
				{
					console.error( '[SteamDB] Quick sell error', e );
				}
			} );
	}

	/**
	 * @param {HTMLElement} element
	 * @param {string} classid
	 * @param {string} assetid
	 * @param {AbortSignal} signal
	 */
	function LoadGiftInformation( element, classid, assetid, signal )
	{
		const linkSpan = document.createElement( 'span' );
		linkSpan.textContent = i18n.view_on_steamdb;

		const link = document.createElement( 'a' );
		link.className = 'btnv6_blue_hoverfade btn_small_thin';
		link.href = '#';
		link.target = '_blank';
		link.append( linkSpan );

		element.append( link );

		const CreateOwnedIcon = () =>
		{
			const ownedSpan = document.createElement( 'span' );
			ownedSpan.textContent = ' ' + i18n.in_library;

			const ownedIcon = document.createElement( 'i' );
			ownedIcon.className = 'ico16 thumb_upv6';
			ownedSpan.prepend( ownedIcon );

			const ownedLink = document.createElement( 'a' );
			ownedLink.className = 'btnv6_blue_hoverfade btn_small_thin';
			ownedLink.append( ownedSpan );

			element.append( ownedLink );
		};

		if( giftCache[ classid ] )
		{
			link.href = `${homepage}sub/${giftCache[ classid ].packageid}/`;

			if( giftCache[ classid ].owned )
			{
				CreateOwnedIcon();
			}

			return;
		}

		link.classList.add( 'btn_disabled' );

		// Fetch gift information
		fetch( `/gifts/${assetid}/validateunpack`, {
			signal,
			headers: {
				'X-Requested-With': 'SteamDB',
			},
		} )
			.then( ( response ) => response.json() )
			.then( ( data ) =>
			{
				if( data?.packageid )
				{
					giftCache[ classid ] = { packageid: data.packageid, owned: data.owned || false };

					link.classList.remove( 'btn_disabled' );
					link.href = `${homepage}sub/${data.packageid}/`;

					if( data.owned )
					{
						CreateOwnedIcon();
					}
				}
			} )
			.catch( ( err ) =>
			{
				if( err.name !== 'AbortError' )
				{
					console.error( '[SteamDB] Gift info error', err );
				}
			} );
	}
} )() );
