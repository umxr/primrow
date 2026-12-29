// The command "pnpm --filter @primrow/sdk types" made this file from /openapi.json.

export interface paths {
    "/healthz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Tell if the server process operates */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The process operates */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/readyz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Tell if the server and its dependencies can process requests */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description All dependencies are available */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Readiness"];
                    };
                };
                /** @description One or more dependencies are not available */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Readiness"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/autocomplete": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Find products while the shopper writes */
        get: {
            parameters: {
                query: {
                    /** @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries */
                    country?: string;
                    limit?: number;
                    /** @description The language. A text without a translation is in the default language */
                    locale: string;
                    /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
                    market?: string;
                    /** @description The text that the shopper writes now. The last word can be incomplete */
                    q: string;
                    /** @description Shows the draft of the rules and not the published version. Only for a secret key */
                    rules?: "draft";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The best products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Completions"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Only a secret key can search with the draft of the rules */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/collection-orders": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the collections whose order in the shop comes from Primrow */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The collections and their state */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["CollectionOrders"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description This server has no connection to a shop platform */
                501: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/collection-orders/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Give a collection in the shop the order of the published rules
         * @description The pages of the shop then have the pinned, boosted and buried products at their places. A hidden product is last, because the shop has no function to hide it in one collection. The server saves the order of the merchant first. It continues to write each new order, usually less than a minute after a change.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The server writes the order soon */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has no such collection, or it has no order from Primrow */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The app has no permission to change collections, or too many have an order */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description This server has no connection to a shop platform */
                501: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        post?: never;
        /**
         * Give a collection in the shop the order of the merchant again
         * @description Do this before you uninstall the app. After that, Primrow has no access and the last order stays in the shop.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The server restores the order soon */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has no such collection, or it has no order from Primrow */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description This server has no connection to a shop platform */
                501: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/collections": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Find the collections of the store */
        get: {
            parameters: {
                query?: {
                    /** @description Repeat the parameter for more IDs. 100 at most */
                    id?: string[];
                    limit?: number;
                    page?: number;
                    /** @description A part of the title. Without it, the answer has all collections */
                    q?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description One page, in the order of the titles */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Collections"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/collections/{id}/products": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the products of a collection
         * @description The list is empty when the collection does not exist. Repeat a filter to accept more than one value. A product must match all different filters, and one variant must match all filters for options, price and availability. The values are in the default language of the store. You can use 10 filters and 50 values.
         */
        get: {
            parameters: {
                query: {
                    /**
                     * @description The filters whose values the answer has, with the number of products: vendor, type, tag, available, price, option.<name>, metafield.<key> and number.<key>. 10 at most. "store" means all filters that the merchant selected, in their order
                     * @example [
                     *       "vendor",
                     *       "option.Color",
                     *       "price"
                     *     ]
                     */
                    count?: string[];
                    /** @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries */
                    country?: string;
                    /** @description Only products that a shopper can buy */
                    "filter.available"?: true;
                    /** @description The highest price, in the market */
                    "filter.price.max"?: number;
                    /** @description The lowest price, in the market */
                    "filter.price.min"?: number;
                    /** @description One of these tags */
                    "filter.tag"?: string[];
                    /** @description One of these product types */
                    "filter.type"?: string[];
                    /** @description One of these vendors */
                    "filter.vendor"?: string[];
                    /**
                     * @description The filters with a name of the merchant: filter.option.<name>, filter.metafield.<key>, filter.number.<key>.min and filter.number.<key>.max
                     * @example {
                     *       "filter.option.Color": [
                     *         "Red",
                     *         "Blue"
                     *       ],
                     *       "filter.number.custom.weight.max": 200
                     *     }
                     */
                    filters?: {
                        [key: string]: string[] | number;
                    };
                    /** @description The products on each page. page * limit can be 10000 at most */
                    limit?: number;
                    /** @description Tells that all shoppers can see this page, so it is not in an editor or a preview. Primrow remembers the first good answer of a public key to such a page, and nothing about the shopper */
                    live?: "true";
                    /** @description The language. A text without a translation is in the default language */
                    locale: string;
                    /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
                    market?: string;
                    page?: number;
                    /** @description Shows the draft of the rules and not the published version. Only for a secret key */
                    rules?: "draft";
                    /** @description "collection" is the order of the merchant. The price is the lowest price of a product. Products without a price are last */
                    sort?: "collection" | "price_asc" | "price_desc";
                };
                header?: never;
                path: {
                    /** @description The ID of the collection. Encode it, because it can contain a slash */
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description One page of products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SearchResults"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Only a secret key can search with the draft of the rules */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/events": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Tell what a shopper did, with the consent of the shopper
         * @description The server keeps the events for 90 days. It accepts each content type, because a browser asks for permission before it sends `application/json` to a different site.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewEvents"];
                };
            };
            responses: {
                /** @description The server has the events */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The body is not valid, or it does not tell the consent */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/filters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read the filters of the storefront */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The filters of the merchant */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["StoreFilters"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        /**
         * Replace the filters of the storefront
         * @description A search with "count=store" gives these filters. The groups also operate in each other search. The change is visible after 10 seconds at most.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewStoreFilters"];
                };
            };
            responses: {
                /** @description The new filters */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["StoreFilters"];
                    };
                };
                /** @description The request is not valid. The old filters stay */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The filters now have a different version. Read them again */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/filters/available": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the filters that the storefront can have
         * @description The options and the metafields come from the products in the index, also from those that shoppers cannot see. A metafield stays in the list until the next new index. The values of a filter are in the preview with `count`.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The names of the filters */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["AvailableFilters"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/keys": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the API keys of the store */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description All keys. The oldest one is first */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            keys: components["schemas"]["ApiKey"][];
                        };
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Make a new API key
         * @description The server cannot show a secret key again, so save it immediately.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewApiKey"];
                };
            };
            responses: {
                /** @description The new key */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: date-time */
                            createdAt: string;
                            id: string;
                            /** @description The IDs of the people who led to the invitation of this person, as in the list of the people */
                            invitedBy?: string[];
                            /** @description Only the answer to a new key contains a secret key */
                            key: string;
                            madeBy?: components["schemas"]["RuleAuthor"] & unknown;
                            name: string;
                            /** @description The ID of the person at the start: this person made the key, or made the key that made it, and so on. It stays after the deletion of these keys and of the person. Absent when the server does not know the person */
                            personId?: string;
                            /**
                             * @description A public key can only search. A secret key can also change the keys
                             * @enum {string}
                             */
                            type: "public" | "secret";
                        };
                    };
                };
                /** @description The request is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has too many keys. Delete one first */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/keys/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Delete an API key
         * @description The servers refuse the key after some seconds.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The key is deleted */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has no key with this ID */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/order-tracking": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Tell if the shop sends the cart and the orders of the shoppers */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The present state */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OrderTracking"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description This server has no connection to a shop platform, or it does not know its public address */
                501: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The shop platform does not answer */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        /**
         * Count the cart and the orders of the shoppers who permit the analytics
         * @description The merchant must first give the app the permission in the admin of the shop. The report about the searches then has the cart, the orders and the revenue.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The new state */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["OrderTracking"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The app has no permission to read the events of the shoppers */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description This server has no connection to a shop platform, or it does not know its public address */
                501: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The shop platform does not answer */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        post?: never;
        /**
         * Stop to count the cart and the orders
         * @description The app also gives its permission back. The present numbers stay.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The shop sends nothing more */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description This server has no connection to a shop platform, or it does not know its public address */
                501: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The shop platform does not answer */
                502: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/preview/collections/{id}/products": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the products of a collection with the draft of the rules
         * @description Shows what the shoppers get after the draft is published, and why. Repeat a filter to accept more than one value. A product must match all different filters, and one variant must match all filters for options, price and availability. The values are in the default language of the store. You can use 10 filters and 50 values.
         */
        get: {
            parameters: {
                query: {
                    /** @description Shows the list with the rules that operate at this time. The products, the prices and the stock are those of now. Without it, the time is now */
                    at?: string;
                    /**
                     * @description The filters whose values the answer has, with the number of products: vendor, type, tag, available, price, option.<name>, metafield.<key> and number.<key>. 10 at most. "store" means all filters that the merchant selected, in their order
                     * @example [
                     *       "vendor",
                     *       "option.Color",
                     *       "price"
                     *     ]
                     */
                    count?: string[];
                    /** @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries */
                    country?: string;
                    /** @description Only products that a shopper can buy */
                    "filter.available"?: true;
                    /** @description The highest price, in the market */
                    "filter.price.max"?: number;
                    /** @description The lowest price, in the market */
                    "filter.price.min"?: number;
                    /** @description One of these tags */
                    "filter.tag"?: string[];
                    /** @description One of these product types */
                    "filter.type"?: string[];
                    /** @description One of these vendors */
                    "filter.vendor"?: string[];
                    /**
                     * @description The filters with a name of the merchant: filter.option.<name>, filter.metafield.<key>, filter.number.<key>.min and filter.number.<key>.max
                     * @example {
                     *       "filter.option.Color": [
                     *         "Red",
                     *         "Blue"
                     *       ],
                     *       "filter.number.custom.weight.max": 200
                     *     }
                     */
                    filters?: {
                        [key: string]: string[] | number;
                    };
                    /** @description The products on each page. page * limit can be 10000 at most */
                    limit?: number;
                    /** @description The language. A text without a translation is in the default language */
                    locale: string;
                    /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
                    market?: string;
                    page?: number;
                    /** @description "collection" is the order of the merchant. The price is the lowest price of a product. Products without a price are last */
                    sort?: "collection" | "price_asc" | "price_desc";
                };
                header?: never;
                path: {
                    /** @description The ID of the collection. Encode it, because it can contain a slash */
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description One page of products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Preview"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/preview/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Search with the draft of the rules
         * @description Shows what the shoppers get after the draft is published, and why. Repeat a filter to accept more than one value. A product must match all different filters, and one variant must match all filters for options, price and availability. The values are in the default language of the store. You can use 10 filters and 50 values.
         */
        get: {
            parameters: {
                query: {
                    /** @description Shows the list with the rules that operate at this time. The products, the prices and the stock are those of now. Without it, the time is now */
                    at?: string;
                    /**
                     * @description The filters whose values the answer has, with the number of products: vendor, type, tag, available, price, option.<name>, metafield.<key> and number.<key>. 10 at most. "store" means all filters that the merchant selected, in their order
                     * @example [
                     *       "vendor",
                     *       "option.Color",
                     *       "price"
                     *     ]
                     */
                    count?: string[];
                    /** @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries */
                    country?: string;
                    /** @description Only products that a shopper can buy */
                    "filter.available"?: true;
                    /** @description The highest price, in the market */
                    "filter.price.max"?: number;
                    /** @description The lowest price, in the market */
                    "filter.price.min"?: number;
                    /** @description One of these tags */
                    "filter.tag"?: string[];
                    /** @description One of these product types */
                    "filter.type"?: string[];
                    /** @description One of these vendors */
                    "filter.vendor"?: string[];
                    /**
                     * @description The filters with a name of the merchant: filter.option.<name>, filter.metafield.<key>, filter.number.<key>.min and filter.number.<key>.max
                     * @example {
                     *       "filter.option.Color": [
                     *         "Red",
                     *         "Blue"
                     *       ],
                     *       "filter.number.custom.weight.max": 200
                     *     }
                     */
                    filters?: {
                        [key: string]: string[] | number;
                    };
                    /** @description The products on each page. page * limit can be 10000 at most */
                    limit?: number;
                    /** @description The language. A text without a translation is in the default language */
                    locale: string;
                    /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
                    market?: string;
                    page?: number;
                    /** @description The words of the shopper. A product must have each word. The last word can be incomplete, and the products with the full word come first. When no product has them, a word can have a typing error. Then a product can have only some of the words, and the answer has `partial`. Without words, the answer has all products */
                    q?: string;
                    /** @description The price is the lowest price of a product. Products without a price are last */
                    sort?: "relevance" | "price_asc" | "price_desc";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description One page of products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Preview"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Search with rules that nobody saved
         * @description Shows what the shoppers would get with only the rules of this request. The server does not keep them, and the draft stays. Repeat a filter to accept more than one value. A product must match all different filters, and one variant must match all filters for options, price and availability. The values are in the default language of the store. You can use 10 filters and 50 values.
         */
        post: {
            parameters: {
                query: {
                    /** @description Shows the list with the rules that operate at this time. The products, the prices and the stock are those of now. Without it, the time is now */
                    at?: string;
                    /**
                     * @description The filters whose values the answer has, with the number of products: vendor, type, tag, available, price, option.<name>, metafield.<key> and number.<key>. 10 at most. "store" means all filters that the merchant selected, in their order
                     * @example [
                     *       "vendor",
                     *       "option.Color",
                     *       "price"
                     *     ]
                     */
                    count?: string[];
                    /** @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries */
                    country?: string;
                    /** @description Only products that a shopper can buy */
                    "filter.available"?: true;
                    /** @description The highest price, in the market */
                    "filter.price.max"?: number;
                    /** @description The lowest price, in the market */
                    "filter.price.min"?: number;
                    /** @description One of these tags */
                    "filter.tag"?: string[];
                    /** @description One of these product types */
                    "filter.type"?: string[];
                    /** @description One of these vendors */
                    "filter.vendor"?: string[];
                    /**
                     * @description The filters with a name of the merchant: filter.option.<name>, filter.metafield.<key>, filter.number.<key>.min and filter.number.<key>.max
                     * @example {
                     *       "filter.option.Color": [
                     *         "Red",
                     *         "Blue"
                     *       ],
                     *       "filter.number.custom.weight.max": 200
                     *     }
                     */
                    filters?: {
                        [key: string]: string[] | number;
                    };
                    /** @description The products on each page. page * limit can be 10000 at most */
                    limit?: number;
                    /** @description The language. A text without a translation is in the default language */
                    locale: string;
                    /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
                    market?: string;
                    page?: number;
                    /** @description The words of the shopper. A product must have each word. The last word can be incomplete, and the products with the full word come first. When no product has them, a word can have a typing error. Then a product can have only some of the words, and the answer has `partial`. Without words, the answer has all products */
                    q?: string;
                    /** @description The price is the lowest price of a product. Products without a price are last */
                    sort?: "relevance" | "price_asc" | "price_desc";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["UnsavedRules"];
                };
            };
            responses: {
                /** @description One page of products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Preview"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/products": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read the names of some products
         * @description For the products of a rule, because a draft of a product is in no search. The answer has the order of the request, and no entry for a product that does not exist.
         */
        get: {
            parameters: {
                query: {
                    /** @description Repeat the parameter for more IDs. 100 at most */
                    id: string[];
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NamedProducts"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/reports/searches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read what the shoppers search, and what each search brings
         * @description The numbers have only the shoppers who permit the analytics. The server counts new events every 10 minutes and keeps the totals for 25 months. An order goes to the last click on the same product in the same visit, and to the day of its search. `texts` does not have the texts that can contain personal data, but `total` and `days` count them. For days that are more than 90 days old, the numbers of a text can be too small, because the server then removes texts with few uses, and a text with very many lines.
         */
        get: {
            parameters: {
                query?: {
                    /** @description The first day, in UTC. Without it, the report has 30 days */
                    from?: string;
                    /** @description The number of texts. The most frequent ones are first */
                    limit?: number;
                    /** @description The ID of a market */
                    market?: string;
                    /** @description Gives only the texts that found no product */
                    only?: "withoutResults";
                    /** @description The last day, in UTC. Without it, today */
                    to?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The numbers of the days */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SearchReport"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/rules/draft": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read the rules that the merchant saved last */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The draft */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RuleDraft"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        /**
         * Replace the draft of the rules
         * @description The shoppers do not see a draft. Use "rules=draft" and a secret key to search with it. Pinned products are first, then boosted, then normal, then buried. In each group, the products keep their usual order. For a product with more than one action, the first of these wins: hide, pin, bury, boost. When two rules pin products, those of the first rule are first. A shopper who sorts by price gets the products of the rules, in the order of the price.
         */
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewRuleDraft"];
                };
            };
            responses: {
                /** @description The new draft */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["RuleDraft"];
                    };
                };
                /** @description The request is not valid. The old rules stay */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The draft now has a different version. Read it again */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/rules/draft/check": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Examine new synonyms and redirects
         * @description Tells for each entry if you can add it to the lists of the draft. The server does not keep the entries, and the draft stays. The answer has the order of the request.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["NewEntries"];
                };
            };
            responses: {
                /** @description What the draft does with each entry */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["EntryVerdicts"];
                    };
                };
                /** @description The request is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/rules/publish": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Give the draft to the shoppers
         * @description The change is visible after 10 seconds at most.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RulesToPublish"];
                };
            };
            responses: {
                /** @description The published version */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PublishedRules"];
                    };
                };
                /** @description The request is not valid. The old rules stay */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The draft now has a different version. Read it again */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/rules/versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List the published versions of the rules */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The version that the shoppers have is first. The server keeps the last 100 */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            versions: components["schemas"]["PublishedRules"][];
                        };
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/rules/versions/{version}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read a published version of the rules */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    version: number | null;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The version and its rules */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PublishedRulesWithContent"];
                    };
                };
                /** @description The version is not a number */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has no published version with this number */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/rules/versions/{version}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Bring an old version of the rules back
         * @description The shoppers get the rules of this version after 10 seconds at most. They become a new version, and the history stays.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    version: number | null;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["RulesToRestore"];
                };
            };
            responses: {
                /** @description The new version */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["PublishedRules"];
                    };
                };
                /** @description The request is not valid. The old rules stay */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has no published version with this number */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The draft has changes that nobody published, it now has a different version than `basedOn`, or shoppers have a different version than `replaces` */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Search the products of a store
         * @description Repeat a filter to accept more than one value. A product must match all different filters, and one variant must match all filters for options, price and availability. The values are in the default language of the store. You can use 10 filters and 50 values.
         */
        get: {
            parameters: {
                query: {
                    /**
                     * @description The filters whose values the answer has, with the number of products: vendor, type, tag, available, price, option.<name>, metafield.<key> and number.<key>. 10 at most. "store" means all filters that the merchant selected, in their order
                     * @example [
                     *       "vendor",
                     *       "option.Color",
                     *       "price"
                     *     ]
                     */
                    count?: string[];
                    /** @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries */
                    country?: string;
                    /** @description Only products that a shopper can buy */
                    "filter.available"?: true;
                    /** @description The highest price, in the market */
                    "filter.price.max"?: number;
                    /** @description The lowest price, in the market */
                    "filter.price.min"?: number;
                    /** @description One of these tags */
                    "filter.tag"?: string[];
                    /** @description One of these product types */
                    "filter.type"?: string[];
                    /** @description One of these vendors */
                    "filter.vendor"?: string[];
                    /**
                     * @description The filters with a name of the merchant: filter.option.<name>, filter.metafield.<key>, filter.number.<key>.min and filter.number.<key>.max
                     * @example {
                     *       "filter.option.Color": [
                     *         "Red",
                     *         "Blue"
                     *       ],
                     *       "filter.number.custom.weight.max": 200
                     *     }
                     */
                    filters?: {
                        [key: string]: string[] | number;
                    };
                    /** @description The products on each page. page * limit can be 10000 at most */
                    limit?: number;
                    /** @description Tells that all shoppers can see this page, so it is not in an editor or a preview. Primrow remembers the first good answer of a public key to such a page, and nothing about the shopper */
                    live?: "true";
                    /** @description The language. A text without a translation is in the default language */
                    locale: string;
                    /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
                    market?: string;
                    page?: number;
                    /** @description The words of the shopper. A product must have each word. The last word can be incomplete, and the products with the full word come first. When no product has them, a word can have a typing error. Then a product can have only some of the words, and the answer has `partial`. Without words, the answer has all products */
                    q?: string;
                    /** @description Shows the draft of the rules and not the published version. Only for a secret key */
                    rules?: "draft";
                    /** @description The price is the lowest price of a product. Products without a price are last */
                    sort?: "relevance" | "price_asc" | "price_desc";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description One page of products */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["SearchResults"];
                    };
                };
                /** @description A parameter is not valid */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Only a secret key can search with the draft of the rules */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/store": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read the language and the markets of the store */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The store */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Store"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/webhooks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the webhooks of the store
         * @description Only for an owner, because an address can contain a secret.
         */
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description All webhooks. The oldest one is first */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            webhooks: components["schemas"]["Webhook"][];
                        };
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        put?: never;
        /**
         * Send a message for each publication of the rules to an address
         * @description The messages have the format of standardwebhooks.com. The server cannot show the secret again, so save it immediately.
         */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["WebhookAddress"];
                };
            };
            responses: {
                /** @description The new webhook */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["NewWebhook"];
                    };
                };
                /** @description The server cannot send a message to this address */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has too many webhooks. Delete one first */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The request is too large */
                413: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The content type is not application/json */
                415: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/webhooks/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Delete a webhook
         * @description The messages that wait go away too.
         */
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description The webhook is deleted */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description The key is not valid, or a secret key is in the address */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The store has no webhook with this ID */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After */
                429: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
                /** @description The service is not available now. Wait for the seconds in Retry-After */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Failure"];
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        ApiKey: {
            /** Format: date-time */
            createdAt: string;
            id: string;
            /** @description The IDs of the people who led to the invitation of this person, as in the list of the people */
            invitedBy?: string[];
            /** @description Only the answer to a new key contains a secret key */
            key?: string;
            madeBy?: components["schemas"]["RuleAuthor"] & unknown;
            name: string;
            /** @description The ID of the person at the start: this person made the key, or made the key that made it, and so on. It stays after the deletion of these keys and of the person. Absent when the server does not know the person */
            personId?: string;
            /**
             * @description A public key can only search. A secret key can also change the keys
             * @enum {string}
             */
            type: "public" | "secret";
        };
        AvailableFilters: {
            filters: {
                /** @example option.Color */
                name: string;
            }[];
            /**
             * @description The store can have more options than this list
             * @enum {boolean}
             */
            partial?: true;
        };
        Collection: {
            id: string;
            /** @description Also counts the drafts */
            products: number;
            /** @description In the default language of the store */
            title: string;
        };
        CollectionOrders: {
            collections: {
                /**
                 * @description The reason that the order, or its end, is not in the shop yet
                 * @enum {string}
                 */
                failure?: "not_permitted" | "refused" | "unavailable";
                id: string;
                /**
                 * @description The order is not in the shop yet ("waiting"), it was there ("written"), the server tries again ("failed"), or the shop gets the order of the merchant again ("ending")
                 * @enum {string}
                 */
                state: "waiting" | "written" | "failed" | "ending";
            }[];
            /** @description True when the app has the permission to change collections in the shop */
            permitted: boolean;
        };
        Collections: {
            collections: components["schemas"]["Collection"][];
            page: number;
            /** @description The collections on all pages */
            total: number;
        };
        Completions: {
            products: components["schemas"]["Product"][];
        };
        /** @description "new": the draft can have the entry. "known": the draft or an entry before it does the same already. "refused": the draft cannot have it, for the reason in `error` */
        EntryVerdict: {
            /** @enum {string} */
            state: "new";
        } | {
            /** @enum {string} */
            state: "known";
        } | {
            error: string;
            /** @enum {string} */
            state: "refused";
        };
        EntryVerdicts: {
            redirects: components["schemas"]["EntryVerdict"][];
            synonyms: components["schemas"]["EntryVerdict"][];
            /** @description The version of the draft */
            version: number;
        };
        Failure: {
            error: string;
        };
        FilterGroup: {
            /**
             * @description The names in other languages
             * @example {
             *       "fr": "Bleu"
             *     }
             */
            labels?: {
                [key: string]: string;
            };
            /**
             * @description The name of the group, for the address and for the shopper. A product with this value is also in the group
             * @example Blue
             */
            value: string;
            /**
             * @description The exact values, in the default language of the store
             * @example [
             *       "Navy",
             *       "Sky"
             *     ]
             */
            values: string[];
        };
        FilterValues: {
            /**
             * @description The name of the parameter that selects a value
             * @example filter.option.Color
             */
            filter: string;
            /** @description The name of an option, in the language of the shopper */
            label?: string;
            max?: number;
            /** @description The lowest price or number. Absent when no product has one */
            min?: number;
            /** @description The value with the most products is first. 100 values at most, and each selected value */
            values?: {
                /** @description The products that the shopper gets with this value and with all other filters */
                count: number;
                /**
                 * @description For the shopper
                 * @example Rouge
                 */
                label: string;
                /**
                 * @description For the address
                 * @example Red
                 */
                value: string;
            }[];
        };
        NamedProduct: {
            id: string;
            image?: {
                url: string;
            };
            /** @description False when no market has the product, such as a draft */
            isPublished: boolean;
            /** @description In the default language of the store */
            title: string;
        };
        NamedProducts: {
            products: components["schemas"]["NamedProduct"][];
        };
        NewApiKey: {
            /**
             * @description Only for you
             * @example Storefront
             */
            name: string;
            /**
             * @description A public key can only search. A secret key can also change the keys
             * @enum {string}
             */
            type: "public" | "secret";
        };
        NewEntries: {
            redirects?: components["schemas"]["Redirect"][];
            synonyms?: components["schemas"]["Synonym"][];
        };
        NewEvents: {
            /**
             * @description Send events only when the shopper permits the analytics
             * @enum {boolean}
             */
            consent: true;
            /**
             * @description The country of the shopper (ISO 3166-1). The answer has only the products and the prices of its market. A country without a market gets the market that the merchant selected for these countries
             * @example GB
             */
            country?: string;
            events: ({
                /**
                 * Format: uuid
                 * @description A new random ID. A second attempt with the same ID does not count two times
                 */
                id: string;
                locale: string;
                /** @description `partial` of the answer */
                partial?: boolean;
                /** @description Primrow does not keep a text with "@", or with a long number that finds nothing, because it can be personal */
                text: string;
                /** @description `total` of the answer. Absent when the shopper opened a suggestion */
                total?: number;
                /** @enum {string} */
                type: "search";
            } | {
                /**
                 * Format: uuid
                 * @description A new random ID. A second attempt with the same ID does not count two times
                 */
                id: string;
                /** @description The place in the list, on all pages. The first product has 1 */
                position: number;
                /** @description The ID that the search gave */
                product: string;
                /**
                 * Format: uuid
                 * @description The `id` of the event of this search
                 */
                search: string;
                /** @enum {string} */
                type: "click";
            } | {
                /**
                 * Format: uuid
                 * @description A new random ID. A second attempt with the same ID does not count two times
                 */
                id: string;
                /** @description The ID that the search gave */
                product: string;
                quantity: number;
                /** @enum {string} */
                type: "cart";
            } | {
                /**
                 * @description The code of ISO 4217. Primrow keeps an order in a currency that it does not know as "XXX"
                 * @example GBP
                 */
                currency: string;
                /**
                 * Format: uuid
                 * @description A new random ID. A second attempt with the same ID does not count two times
                 */
                id: string;
                products: {
                    /**
                     * @description For all pieces together
                     * @example 39.80
                     */
                    amount: string;
                    /** @description The ID that the search gave */
                    product: string;
                    quantity: number;
                }[];
                /** @enum {string} */
                type: "order";
            })[];
            /** @description The ID of the market, if you know it. Send "country" or "market", and not both */
            market?: string;
            /**
             * Format: uuid
             * @description A random ID that ends with the visit. It must not tell who the shopper is
             */
            session: string;
        };
        NewRuleDraft: {
            /** @description The version that you changed. When the draft has a different version now, the server refuses the request, and the changes of the other person stay */
            basedOn?: number;
            /** @description The pages that the storefront shows for some search texts */
            redirects?: components["schemas"]["Redirect"][];
            rules: components["schemas"]["Rule"][];
            /** @description Texts that mean the same, for all languages. A synonym of a synonym does not count */
            synonyms?: components["schemas"]["Synonym"][];
        };
        NewStoreFilters: {
            /** @description The version that you changed. When the filters have a different version now, the server refuses the request, and the changes of the other person stay */
            basedOn?: number;
            /** @description The storefront gets them in this order */
            filters: components["schemas"]["StoreFilter"][];
            /** @description Has no function. Send it as `basedOn` */
            version?: number;
        };
        NewWebhook: components["schemas"]["Webhook"] & {
            /**
             * @description Your server examines the signature of each message with it
             * @example whsec_...
             */
            secret: string;
        };
        OrderTracking: {
            /**
             * @description The shop tells the cart and the orders ("on"), it tells them after some minutes ("waiting"), or the merchant did not permit it ("off")
             * @enum {string}
             */
            state: "on" | "waiting" | "off";
        };
        Preview: components["schemas"]["SearchResults"] & {
            /** @description The draft that gave this list */
            draft: {
                /**
                 * @description The rules of this list that operate only at a different time
                 * @example [
                 *       5
                 *     ]
                 */
                otherTimes: number[];
                /**
                 * @description The rules that operate in this list, as places in the `rules` of the draft. The first place is 0
                 * @example [
                 *       0,
                 *       3
                 *     ]
                 */
                rules: number[];
                /** @description 0 for rules that nobody saved */
                version: number;
            };
            products?: components["schemas"]["PreviewProduct"][];
        };
        PreviewProduct: components["schemas"]["Product"] & {
            /**
             * @description The action of the draft for the product. It gives the product its place, but not in an order by price. Absent when it has none
             * @enum {string}
             */
            rule?: "pin" | "bury" | "boost";
        };
        Product: {
            /** @description True when a shopper can buy one or more variants */
            available: boolean;
            handle?: string;
            id: string;
            image?: {
                alt?: string;
                url: string;
            };
            /** @description Absent when the product has no price in the market */
            price?: {
                /**
                 * @description The price before a reduction, of the variant with the lowest price
                 * @example 19.90
                 */
                compareAt?: string;
                /** @example GBP */
                currency: string;
                /** @example 19.90 */
                max: string;
                /** @example 19.90 */
                min: string;
            };
            title: string;
            vendor?: string;
        };
        PublishedRules: {
            /** @description All who changed the draft after the version before this one. Empty for a restored version, and for a version from before the server recorded this */
            changedBy: (components["schemas"]["RuleAuthor"] & unknown)[];
            /** Format: date-time */
            publishedAt: string;
            publishedBy?: components["schemas"]["RuleAuthor"];
            /** @description The older version that has the same rules */
            restoredFrom?: number;
            version: number;
        };
        PublishedRulesWithContent: components["schemas"]["PublishedRules"] & {
            /** @description The pages that the storefront shows for some search texts */
            redirects?: components["schemas"]["Redirect"][];
            rules: components["schemas"]["Rule"][];
            /** @description Texts that mean the same, for all languages. A synonym of a synonym does not count */
            synonyms?: components["schemas"]["Synonym"][];
        };
        Readiness: {
            dependencies: {
                [key: string]: "up" | "down";
            };
            ready: boolean;
        };
        Redirect: {
            /**
             * @example [
             *       "delivery",
             *       "shipping costs"
             *     ]
             */
            queries: string[];
            /** @example /pages/delivery */
            url: string;
        };
        Rule: {
            /** @description These products are before the normal products */
            boost?: components["schemas"]["RuleProducts"][];
            /** @description These products are after the normal products */
            bury?: components["schemas"]["RuleProducts"][];
            /**
             * @description The rule operates in these collections
             * @example [
             *       "gid://shopify/Collection/1"
             *     ]
             */
            collections?: string[];
            /**
             * Format: date-time
             * @description The rule stops at this time. Without it, it does not stop
             * @example 2027-11-30T09:00:00Z
             */
            endsAt?: string;
            /** @description These products are not in the list */
            hide?: components["schemas"]["RuleProducts"][];
            /**
             * @description Only for you
             * @example Summer
             */
            name?: string;
            /** @description The first products, in this order. In a search, they do not need the words of the shopper. They always need the market and the filters of the shopper, and the collection */
            pin?: string[];
            /**
             * @description The rule operates when a shopper searches for one of these texts. Capital letters, accents, spaces, signs, hyphens and a plural in English or German make no difference. A different word does
             * @example [
             *       "shirt",
             *       "linen shirt"
             *     ]
             */
            queries?: string[];
            /**
             * Format: date-time
             * @description The rule operates from this time. Without it, it operates immediately
             * @example 2027-11-26T09:00:00Z
             */
            startsAt?: string;
        };
        /** @description Absent for a version from before the server recorded this */
        RuleAuthor: {
            id: string;
            /** @enum {string} */
            type: "person" | "key";
        };
        RuleDraft: {
            /** @description True when the shoppers have this version */
            published: boolean;
            /** @description The pages that the storefront shows for some search texts */
            redirects?: components["schemas"]["Redirect"][];
            rules: components["schemas"]["Rule"][];
            /** @description Texts that mean the same, for all languages. A synonym of a synonym does not count */
            synonyms?: components["schemas"]["Synonym"][];
            /** @description 0 when the store has no rules yet */
            version: number;
        };
        RuleProducts: {
            products: string[];
        } | {
            /**
             * @description vendor, type, tag, available, option.<name>, metafield.<key> or collection. With "collection", the values are the IDs of collections, and the part selects their products. The `collections` of a rule are different: they tell where the rule operates
             * @example tag
             */
            filter: string;
            /**
             * @description The exact values, in the default language of the store. A product needs one of them. For "available", one value: "true" or "false". A collection that does not exist has no products, and gives no error
             * @example [
             *       "new"
             *     ]
             */
            values: string[];
        };
        RulesToPublish: {
            /** @description The version of the draft */
            version: number;
        };
        RulesToRestore: {
            /** @description The version of the draft that you saw. It is necessary when the draft has changes that nobody published, because this request removes them */
            basedOn?: number;
            /** @description The version that shoppers had when you decided. When a different person published after that, the status is 409 */
            replaces?: number;
        };
        SearchNumbers: {
            /** @description The searches whose product came into the cart */
            carted: number;
            /**
             * @description `carted` for each search, from 0 to 1
             * @example 0.25
             */
            cartRate: number | null;
            /** @description The searches with a click on a product */
            clicked: number;
            /**
             * @description `clicked` for each search, from 0 to 1
             * @example 0.25
             */
            clickRate: number | null;
            /**
             * @description `ordered` for each search, from 0 to 1
             * @example 0.25
             */
            conversionRate: number | null;
            /** @description The searches whose product the shopper ordered */
            ordered: number;
            /** @description The searches whose products have only some of the words */
            partial: number;
            /** @description For the ordered products of a search or a suggestion */
            revenue: {
                /** @example 39.80 */
                amount: string;
                currency: string;
            }[];
            /** @description A text counts one time in a visit, and again after midnight in UTC */
            searches: number;
            /** @description The suggestions that the shoppers opened. They are not in `searches` */
            suggestions: number;
            /** @description The searches that found no product */
            withoutResults: number;
        };
        SearchReport: {
            days: {
                /** @description The searches whose product came into the cart */
                carted: number;
                /**
                 * @description `carted` for each search, from 0 to 1
                 * @example 0.25
                 */
                cartRate: number | null;
                /** @description The searches with a click on a product */
                clicked: number;
                /**
                 * @description `clicked` for each search, from 0 to 1
                 * @example 0.25
                 */
                clickRate: number | null;
                /**
                 * @description `ordered` for each search, from 0 to 1
                 * @example 0.25
                 */
                conversionRate: number | null;
                /**
                 * Format: date
                 * @example 2027-01-31
                 */
                day: string;
                /** @description The store had its maximum number of events on this day, so the numbers are too small */
                incomplete: boolean;
                /** @description The searches whose product the shopper ordered */
                ordered: number;
                /** @description The searches whose products have only some of the words */
                partial: number;
                /** @description For the ordered products of a search or a suggestion */
                revenue: {
                    /** @example 39.80 */
                    amount: string;
                    currency: string;
                }[];
                /** @description A text counts one time in a visit, and again after midnight in UTC */
                searches: number;
                /** @description The suggestions that the shoppers opened. They are not in `searches` */
                suggestions: number;
                /** @description The searches that found no product */
                withoutResults: number;
            }[];
            /**
             * Format: date
             * @example 2027-01-31
             */
            from: string;
            texts: {
                /** @description The searches whose product came into the cart */
                carted: number;
                /**
                 * @description `carted` for each search, from 0 to 1
                 * @example 0.25
                 */
                cartRate: number | null;
                /** @description The searches with a click on a product */
                clicked: number;
                /**
                 * @description `clicked` for each search, from 0 to 1
                 * @example 0.25
                 */
                clickRate: number | null;
                /**
                 * @description `ordered` for each search, from 0 to 1
                 * @example 0.25
                 */
                conversionRate: number | null;
                /** @description The searches whose product the shopper ordered */
                ordered: number;
                /** @description The searches whose products have only some of the words */
                partial: number;
                /** @description For the ordered products of a search or a suggestion */
                revenue: {
                    /** @example 39.80 */
                    amount: string;
                    currency: string;
                }[];
                /** @description A text counts one time in a visit, and again after midnight in UTC */
                searches: number;
                /** @description The suggestions that the shoppers opened. They are not in `searches` */
                suggestions: number;
                text: string;
                /** @description The searches that found no product */
                withoutResults: number;
            }[];
            /**
             * Format: date
             * @example 2027-01-31
             */
            to: string;
            total: components["schemas"]["SearchNumbers"];
        };
        SearchResults: {
            /** @description Only when the request has `count`, and in the same order */
            filters?: components["schemas"]["FilterValues"][];
            page: number;
            /**
             * @description Only in a search. No product has all words of `q`, so these products have only some of them, and a product that the merchant pinned can have none. Tell the shopper
             * @enum {boolean}
             */
            partial?: true;
            products: components["schemas"]["Product"][];
            /**
             * @description Only in a search. The page that the merchant wants to show for this text, and not the products
             * @example /pages/delivery
             */
            redirect?: string;
            /** @description The products on all pages */
            total: number;
        };
        Store: {
            /**
             * @description The default language
             * @example en
             */
            locale: string;
            /** @description When the platform has a market for all other countries, it is the first one. A new market can have no products until the import is complete */
            markets: {
                /**
                 * @example [
                 *       "GB",
                 *       "IE"
                 *     ]
                 */
                countries: string[];
                /** @example GBP */
                currency: string;
                id: string;
            }[];
        };
        StoreFilter: {
            groups?: components["schemas"]["FilterGroup"][];
            /**
             * @description vendor, type, tag, available, price, option.<name>, metafield.<key> or number.<key>
             * @example option.Color
             */
            name: string;
        };
        StoreFilters: {
            /** @description The storefront gets them in this order */
            filters: components["schemas"]["StoreFilter"][];
            /** @description 0 when the store saved no filters yet */
            version: number;
        };
        Synonym: {
            /**
             * @description A search for one of these texts also finds the products of the others
             * @example [
             *       "sofa",
             *       "couch"
             *     ]
             */
            words: string[];
        } | {
            /**
             * @example [
             *       "laptop"
             *     ]
             */
            from: string[];
            /**
             * @description A search for a text in "from" also finds the products of these texts
             * @example [
             *       "notebook"
             *     ]
             */
            to: string[];
        };
        UnsavedRules: {
            /** @description The pages that the storefront shows for some search texts */
            redirects?: components["schemas"]["Redirect"][];
            rules: components["schemas"]["Rule"][];
            /** @description Texts that mean the same, for all languages. A synonym of a synonym does not count */
            synonyms?: components["schemas"]["Synonym"][];
        };
        Webhook: {
            /** Format: date-time */
            createdAt: string;
            id: string;
            lastAttempt?: {
                /** Format: date-time */
                at: string;
                /** @description The reason when there is no answer */
                error?: string;
                /** @description The status of the answer */
                status?: number;
            };
            url: string;
            /** @description The number of messages that your server did not accept until now */
            waiting: number;
        };
        WebhookAddress: {
            /** @example https://shop.example.com/primrow */
            url: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
