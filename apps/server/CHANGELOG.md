# Changelog

## [0.2.0](https://github.com/umxr/primrow/compare/server-v0.1.1...server-v0.2.0) (2027-01-01)


### Features

* **shopify:** read and show the plan that a merchant selects in Shopify ([#269](https://github.com/umxr/primrow/issues/269)) ([2eade56](https://github.com/umxr/primrow/commit/2eade560ce6229a7117983c525395deed318a797))
* **shopify:** stop the search of a store without a plan ([#273](https://github.com/umxr/primrow/issues/273)) ([50a1d96](https://github.com/umxr/primrow/commit/50a1d9646a490a04b947fac478385009a72b555e))


### Bug Fixes

* **shopify:** tell about each stop in the app, and make a stop the same for each key ([#276](https://github.com/umxr/primrow/issues/276)) ([da7c107](https://github.com/umxr/primrow/commit/da7c1074955810c07a0410da5df109dcaa327bd8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/core bumped to 0.2.0
    * @primrow/search bumped to 0.1.1
    * @primrow/shopify bumped to 0.2.0

## [0.1.1](https://github.com/umxr/primrow/compare/server-v0.1.0...server-v0.1.1) (2026-12-30)


### Bug Fixes

* **admin:** show the catalog when the first import ends ([#237](https://github.com/umxr/primrow/issues/237)) ([42b8b72](https://github.com/umxr/primrow/commit/42b8b72c69b20d7e1d5f73f0a2226f59d2687bc6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/shopify bumped to 0.1.1

## 0.1.0 (2026-12-30)


### Features

* **admin:** add a page for the filters of the storefront ([#66](https://github.com/umxr/primrow/issues/66)) ([55e0efa](https://github.com/umxr/primrow/commit/55e0efa0edb803bca2d8ac31141f93e2859d39b7))
* **admin:** add a page for the history of the rules ([#69](https://github.com/umxr/primrow/issues/69)) ([f79e90b](https://github.com/umxr/primrow/commit/f79e90b5ce81dd50dcc3ab543cca01440625c7bd))
* **admin:** give a collection in the Shopify theme the order of the rules ([#93](https://github.com/umxr/primrow/issues/93)) ([0138041](https://github.com/umxr/primrow/commit/0138041202a270ce3020ef2c43319ccd710e42fe))
* **admin:** import synonyms and redirects from a file ([#143](https://github.com/umxr/primrow/issues/143)) ([8a80bbf](https://github.com/umxr/primrow/commit/8a80bbf652e8fd59cf4fd78f85ddd926694762a8))
* **admin:** let a merchandiser give the products of a list their places ([#59](https://github.com/umxr/primrow/issues/59)) ([bbd9416](https://github.com/umxr/primrow/commit/bbd941619484895b8c9a8d2ba719ce579a21826a))
* **admin:** plan the rule of a sale on the page ([#71](https://github.com/umxr/primrow/issues/71)) ([e8d5bde](https://github.com/umxr/primrow/commit/e8d5bdeb744f862a0103478cb7eb965e03ed8f74))
* **admin:** show a new merchant the first steps ([#142](https://github.com/umxr/primrow/issues/142)) ([91561d1](https://github.com/umxr/primrow/commit/91561d1bd4f5737658cb04c039629cbcedcaf21b))
* **admin:** show pages for the sign-in and the people ([#52](https://github.com/umxr/primrow/issues/52)) ([29f70d9](https://github.com/umxr/primrow/commit/29f70d9ec906dd9626cc49702c4833e6a6a97963))
* **admin:** tell if the theme is connected, and open the theme editor ([#100](https://github.com/umxr/primrow/issues/100)) ([2d53791](https://github.com/umxr/primrow/commit/2d53791c4e83caf9c9b49dd87a6477326c446f06))
* **admin:** tell the merchant about a stopped store ([#219](https://github.com/umxr/primrow/issues/219)) ([0d488ca](https://github.com/umxr/primrow/commit/0d488ca747331d2cfcd28ee7a6b470a5ade67a0f))
* **core:** add the platform-neutral catalog data model ([#6](https://github.com/umxr/primrow/issues/6)) ([0d41a45](https://github.com/umxr/primrow/commit/0d41a451e932bf913342768ac080b257c6393948))
* **core:** keep a maximum of report lines for the recent days of each store ([#195](https://github.com/umxr/primrow/issues/195)) ([8a32824](https://github.com/umxr/primrow/commit/8a32824442639c5341431fd3bc5590fe90c90267))
* **filters:** save and publish the filters with the rules ([#199](https://github.com/umxr/primrow/issues/199)) ([a40012b](https://github.com/umxr/primrow/commit/a40012b04ef59d41e22000e6a0082f5073ba0a34))
* **plans:** tell the merchant and the operator how much of a plan a store uses ([#227](https://github.com/umxr/primrow/issues/227)) ([d92c5c2](https://github.com/umxr/primrow/commit/d92c5c215621b76c5dfc8f56aa202c5e63e47b72))
* **reports:** keep only the most used texts of old months ([#171](https://github.com/umxr/primrow/issues/171)) ([05d569d](https://github.com/umxr/primrow/commit/05d569dfc14124a8d5a05dd8bd0725c2534e9f07))
* **rules:** let a rule operate only in some markets ([#222](https://github.com/umxr/primrow/issues/222)) ([4cd0b28](https://github.com/umxr/primrow/commit/4cd0b280a3910b3dd55ea7705203a4d1a63da67b))
* **rules:** select the products of a collection in a rule ([#184](https://github.com/umxr/primrow/issues/184)) ([8892a8a](https://github.com/umxr/primrow/commit/8892a8a448a06b7b5af5c743f5ac3419fc8e43df))
* **search:** accept an incomplete last word ([#99](https://github.com/umxr/primrow/issues/99)) ([74d3693](https://github.com/umxr/primrow/commit/74d3693601531c2283a70bb9ba9f2524c1e03b91))
* **search:** accept word forms and typing errors, and complete words ([#18](https://github.com/umxr/primrow/issues/18)) ([21be43f](https://github.com/umxr/primrow/commit/21be43f4b1c4e850c9916cbba27e35081bb4dccf))
* **search:** count the products of each filter value ([#22](https://github.com/umxr/primrow/issues/22)) ([b2733ac](https://github.com/umxr/primrow/commit/b2733ac66dd61e33d7fc1f3749633f81f401062b))
* **search:** filter products by each source, for the same variant ([#20](https://github.com/umxr/primrow/issues/20)) ([7811116](https://github.com/umxr/primrow/commit/78111161582d9c3920e8662349a16cbe7f15889f))
* **search:** find products in German ([#126](https://github.com/umxr/primrow/issues/126)) ([ed99da5](https://github.com/umxr/primrow/commit/ed99da55143c58470b66879f4cee9d330d21a46e))
* **search:** find the products with the most words of a sentence ([#33](https://github.com/umxr/primrow/issues/33)) ([65c99e0](https://github.com/umxr/primrow/commit/65c99e068a21a16f8d13c7121333c4e3254d7cb2))
* **search:** index the catalog with no downtime ([#11](https://github.com/umxr/primrow/issues/11)) ([35cc3c4](https://github.com/umxr/primrow/commit/35cc3c44d389bc59d2e31ac299c416e54dde5c95))
* **server:** count the searches of each store for each month ([#194](https://github.com/umxr/primrow/issues/194)) ([e98f461](https://github.com/umxr/primrow/commit/e98f461a75d5c3b4bb5a1431dd9944a8b077af67))
* **server:** end the access of the people and the secret keys with the uninstall ([#173](https://github.com/umxr/primrow/issues/173)) ([12affcd](https://github.com/umxr/primrow/commit/12affcdb5b01f9a18cbeb182d26c7d789925d446))
* **server:** find products by the synonyms of the merchant ([#26](https://github.com/umxr/primrow/issues/26)) ([7d4032d](https://github.com/umxr/primrow/commit/7d4032d52c8a45a447bcde4cf6f23466261f3d99))
* **server:** give a screen the collections, the products and a preview of the draft ([#55](https://github.com/umxr/primrow/issues/55)) ([10f48d4](https://github.com/umxr/primrow/commit/10f48d492f31d6a39d7afca93b76829d5be829d7))
* **server:** give each person a role in the store ([#47](https://github.com/umxr/primrow/issues/47)) ([16a6a0c](https://github.com/umxr/primrow/commit/16a6a0ced73a3b570dad926532c6030cd84be977))
* **server:** keep a maximum number of events for all stores together ([#192](https://github.com/umxr/primrow/issues/192)) ([5ad9d03](https://github.com/umxr/primrow/commit/5ad9d03bc55ed9cf2a4ce9daac0ac7dfd8ea6db6))
* **server:** keep the events of a shopper with consent ([#103](https://github.com/umxr/primrow/issues/103)) ([85a2244](https://github.com/umxr/primrow/commit/85a22442f15ddcc30184d63ea20b0334faa01d0b))
* **server:** let a person sign in with Google ([#54](https://github.com/umxr/primrow/issues/54)) ([528b3b1](https://github.com/umxr/primrow/commit/528b3b1ae6ce7f93bd489a0fdafbfc4e43d3c8ef))
* **server:** let a person sign in without Shopify ([#51](https://github.com/umxr/primrow/issues/51)) ([4b44a74](https://github.com/umxr/primrow/commit/4b44a74807821df394b6f306c960d2fa0df7473e))
* **server:** let only a person make and delete API keys ([#182](https://github.com/umxr/primrow/issues/182)) ([163f381](https://github.com/umxr/primrow/commit/163f38164f63ff24b90de69b3d86ca34f4ce57a3))
* **server:** let the merchant pin, boost, bury and hide products ([#24](https://github.com/umxr/primrow/issues/24)) ([80c358a](https://github.com/umxr/primrow/commit/80c358affd79b262d3d11b3cc0c1e528ab7fbad3))
* **server:** let the merchant select the filters and group their values ([#23](https://github.com/umxr/primrow/issues/23)) ([a606ee2](https://github.com/umxr/primrow/commit/a606ee240883e3b1c63cd95aff0e7101ee87d7f3))
* **server:** limit the events of a store for each day ([#165](https://github.com/umxr/primrow/issues/165)) ([41662b6](https://github.com/umxr/primrow/commit/41662b66acc452dd035f49d6dca43c9d9d781db7))
* **server:** limit wrong keys and false webhooks for each address ([#168](https://github.com/umxr/primrow/issues/168)) ([447ccf9](https://github.com/umxr/primrow/commit/447ccf91aaef9ff7946f1ae3e6f17208990ecb8e))
* **server:** list the possible filters, and refuse a save on an old version ([#63](https://github.com/umxr/primrow/issues/63)) ([33d7e78](https://github.com/umxr/primrow/commit/33d7e7810f131addb82483b876ab7fc631bb92f5))
* **server:** list the products of a collection ([#17](https://github.com/umxr/primrow/issues/17)) ([b3c77a8](https://github.com/umxr/primrow/commit/b3c77a8aa71546d8c32dd052d0a109a3c5b2432d))
* **server:** preview rules that nobody saved ([#76](https://github.com/umxr/primrow/issues/76)) ([11016ed](https://github.com/umxr/primrow/commit/11016ede7dddb0570d0e6ccbe3cfa9846be17083))
* **server:** record who gave a person a higher role or the sign-in ([#197](https://github.com/umxr/primrow/issues/197)) ([0e8f68c](https://github.com/umxr/primrow/commit/0e8f68c48893a72a0b42214c13205e2380bee8dd))
* **server:** report what the shoppers search and what each search brings ([#105](https://github.com/umxr/primrow/issues/105)) ([233213a](https://github.com/umxr/primrow/commit/233213a8917e523c0c44766ab6c7e43b38b2c89a))
* **server:** search products with an API key ([#16](https://github.com/umxr/primrow/issues/16)) ([94bb893](https://github.com/umxr/primrow/commit/94bb8939e42e4c6bd29cbfeb21fa5761bb56e14e))
* **server:** search with the country of a shopper ([#28](https://github.com/umxr/primrow/issues/28)) ([4411230](https://github.com/umxr/primrow/commit/44112307010a48a17e11a74791fd81ca43a73253))
* **server:** send a signed message for each publication of the rules ([#67](https://github.com/umxr/primrow/issues/67)) ([1449ff8](https://github.com/umxr/primrow/commit/1449ff813d0ac1f4c77d4b7ad1cb931becff936c))
* **server:** share the search engine between stores and shoppers ([#21](https://github.com/umxr/primrow/issues/21)) ([f745913](https://github.com/umxr/primrow/commit/f7459135da42b761675c3d9a35304b41e1c3dabd))
* **server:** show a page for a search text of the merchant ([#27](https://github.com/umxr/primrow/issues/27)) ([220fb5f](https://github.com/umxr/primrow/commit/220fb5fd58cbe9207a935caf96931a8294f1298a))
* **server:** show the state of each store, and send an alert for a problem ([#144](https://github.com/umxr/primrow/issues/144)) ([000db4d](https://github.com/umxr/primrow/commit/000db4de2eba9f290fe7fee9c62dc9e61c5a3a73))
* **server:** start and end a rule at the times of the merchant ([#65](https://github.com/umxr/primrow/issues/65)) ([1ab0ce7](https://github.com/umxr/primrow/commit/1ab0ce7909163499bab159c67e4c953e71f9028d))
* **server:** stop Primrow for one store ([#218](https://github.com/umxr/primrow/issues/218)) ([b86765d](https://github.com/umxr/primrow/commit/b86765db71c3397f1ed7215aa879ce8cf6d4fc59))
* **server:** tell who changed the rules, and bring an old version back with one request ([#64](https://github.com/umxr/primrow/issues/64)) ([96a109b](https://github.com/umxr/primrow/commit/96a109bb2b6f98151fdc811488cb3ddf360cf285))
* **shopify:** delete a store 7 days after the uninstall without shop/redact ([#150](https://github.com/umxr/primrow/issues/150)) ([b0e80ae](https://github.com/umxr/primrow/commit/b0e80aeae286cc18689ea24702b694fb97f610ed))
* **shopify:** give the theme the address of the server and a public key ([#87](https://github.com/umxr/primrow/issues/87)) ([2820ee9](https://github.com/umxr/primrow/commit/2820ee94b782a2ac5a13379c368c3ca8b700419a))
* **shopify:** import the full catalog in bulk ([#9](https://github.com/umxr/primrow/issues/9)) ([925c2c2](https://github.com/umxr/primrow/commit/925c2c29e9aeb43ff22f7ef770c30e598118626f))
* **shopify:** install the app and keep its access safe ([#7](https://github.com/umxr/primrow/issues/7)) ([7f1eaab](https://github.com/umxr/primrow/commit/7f1eaabc1d6370346d8521d25dcc487b38f9eeae))
* **shopify:** keep the catalog current with webhooks and a regular comparison ([#12](https://github.com/umxr/primrow/issues/12)) ([5dcb1d6](https://github.com/umxr/primrow/commit/5dcb1d6e5c66f8060ae56c83256fb8925617e97f))
* **shopify:** keep the order of a collection on Shopify equal to the rules ([#92](https://github.com/umxr/primrow/issues/92)) ([b756a4e](https://github.com/umxr/primrow/commit/b756a4e57d1e5ae39b7cf45742061cc064c01c29))
* **shopify:** let large collections wait in a queue ([#15](https://github.com/umxr/primrow/issues/15)) ([68997ed](https://github.com/umxr/primrow/commit/68997ed7904c13b1c9176bb927c02a7ff18344fe))
* show who invited each person, and name the ones who stay after a removal ([#178](https://github.com/umxr/primrow/issues/178)) ([be4166c](https://github.com/umxr/primrow/commit/be4166c7bb7f500b06daf1f100eedab7a5bcea8f))
* show who made each API key, and tell the keys of a person who leaves ([#174](https://github.com/umxr/primrow/issues/174)) ([1b7e96d](https://github.com/umxr/primrow/commit/1b7e96db12063ee1ecff76638f2617fc72645583))
* **theme:** count the cart and the orders with a web pixel ([#107](https://github.com/umxr/primrow/issues/107)) ([425f10d](https://github.com/umxr/primrow/commit/425f10df196af5c13ec0aef15dbcca4e5f9d60f3))
* **theme:** tell the searches and the clicks with consent ([#104](https://github.com/umxr/primrow/issues/104)) ([6d18061](https://github.com/umxr/primrow/commit/6d1806128469748694803ec59b7ecaeaf5c032ae))
* **webhooks:** show who made each webhook, and name them when a person leaves ([#186](https://github.com/umxr/primrow/issues/186)) ([f7f28c3](https://github.com/umxr/primrow/commit/f7f28c3007ad6f1944091f79e496bdd7f30c49ec))


### Bug Fixes

* **admin:** show the first steps from the start, so that the page does not move ([#146](https://github.com/umxr/primrow/issues/146)) ([f60a909](https://github.com/umxr/primrow/commit/f60a9098e1b060037b34efaef7ee24fd5ce8e387))
* **admin:** tell that the last changes can be lost after a failed save ([#152](https://github.com/umxr/primrow/issues/152)) ([2555631](https://github.com/umxr/primrow/commit/2555631319b557304bc1ab047ed8cb8471e115e4))
* **admin:** tell what to do when a file or the filters are too large ([#160](https://github.com/umxr/primrow/issues/160)) ([53ff7f4](https://github.com/umxr/primrow/commit/53ff7f4fa808f9594c6568df102bf50d204fb4a4))
* **core:** count the reports of each store in its own transaction ([#185](https://github.com/umxr/primrow/issues/185)) ([a6b6fc9](https://github.com/umxr/primrow/commit/a6b6fc99d5e852b215e84a53c64a9836671e36c3))
* **search:** find a bag, a moth and long sleeves in German ([#225](https://github.com/umxr/primrow/issues/225)) ([07fd13e](https://github.com/umxr/primrow/commit/07fd13e97b7c01bb79d7c5ec728f1619bd65b6f8))
* **search:** keep the live index current while the engine cannot make a new one ([#13](https://github.com/umxr/primrow/issues/13)) ([0ce20dd](https://github.com/umxr/primrow/commit/0ce20dd56966555c8741d8ebc91fb97d0a89b59d))
* **server:** delete a closed store with the guide, and tell each new time of a deletion ([#169](https://github.com/umxr/primrow/issues/169)) ([73ee799](https://github.com/umxr/primrow/commit/73ee7991c57213a049b1fe060dba95f62469db5d))
* **server:** give each preview of unsaved rules a turn ([#145](https://github.com/umxr/primrow/issues/145)) ([ed2a4a2](https://github.com/umxr/primrow/commit/ed2a4a2e5aa0bfdc093e5ed816709d1fe1e58cd5))
* **server:** give each save of rules and filters a turn ([#147](https://github.com/umxr/primrow/issues/147)) ([0428e56](https://github.com/umxr/primrow/commit/0428e561d8ac9de57f5f0e834e0a790cd91d8b58))
* **server:** keep the sign-ins with Google of two tabs apart, and always answer with a page ([#56](https://github.com/umxr/primrow/issues/56)) ([46ddbed](https://github.com/umxr/primrow/commit/46ddbedd288c9926cefb5a9e0df40ef9c2721bfd))
* **server:** limit the cookies of a sign-in with Google, and tell the cause of a failure ([#60](https://github.com/umxr/primrow/issues/60)) ([c5ef841](https://github.com/umxr/primrow/commit/c5ef84136f5dc3df696e165e2b6a02a50c19d179))
* **server:** limit the parts of a synonym ([#30](https://github.com/umxr/primrow/issues/30)) ([3aeffec](https://github.com/umxr/primrow/commit/3aeffeca8a9305bb425a71f1d75b926fe160c456))
* **server:** limit what the receiver of a webhook can send below TLS ([#70](https://github.com/umxr/primrow/issues/70)) ([7333aea](https://github.com/umxr/primrow/commit/7333aea9c95bf31ef9abb5607904aa845145d17f))
* **server:** read the waiting changes of all stores one time ([#221](https://github.com/umxr/primrow/issues/221)) ([de7262f](https://github.com/umxr/primrow/commit/de7262f09070abc4b69dd9153188b1bcda6c2c9e))
* **server:** share the events of a day in one IPv6 site, and refuse filters with many levels ([#210](https://github.com/umxr/primrow/issues/210)) ([3619d1c](https://github.com/umxr/primrow/commit/3619d1c09b85b046624490a73a6e2a5e52b30970))
* **server:** share the memory for large requests between the stores ([#156](https://github.com/umxr/primrow/issues/156)) ([b81b08d](https://github.com/umxr/primrow/commit/b81b08d9889fb1aae53d0d3b25d10b8ab1fd8b85))
* **shopify:** count each order one time when a store has two apps ([#200](https://github.com/umxr/primrow/issues/200)) ([96c702e](https://github.com/umxr/primrow/commit/96c702e15de5c99e38f9d5b78dcfed69a21862cc))
* **shopify:** leave no pixel when the count ends during a comparison ([#223](https://github.com/umxr/primrow/issues/223)) ([7dce6b7](https://github.com/umxr/primrow/commit/7dce6b70e482f3512b8d93d55f3d1c88e2ad78cb))
* **shopify:** name the store in the log, and tell about an app without settings ([#217](https://github.com/umxr/primrow/issues/217)) ([95c035e](https://github.com/umxr/primrow/commit/95c035e262ebc8bb1a619eaa615b453d00556927))
* **sign-in:** limit the emails of a day, and need the number of proxies ([#209](https://github.com/umxr/primrow/issues/209)) ([cd7e53c](https://github.com/umxr/primrow/commit/cd7e53c2800a9de47ebfb85cffcaec27cdb02ff1))


### Performance Improvements

* **search:** find the products with the most words in less time ([#37](https://github.com/umxr/primrow/issues/37)) ([9265bb6](https://github.com/umxr/primrow/commit/9265bb679802c115e3d6b5bb2513d7c3541ec9d8))
* **server:** examine large rules in parts, and prepare a draft one time ([#84](https://github.com/umxr/primrow/issues/84)) ([95f4e8e](https://github.com/umxr/primrow/commit/95f4e8e53dc880070ea17310e67349215e7ebd2e))
* **server:** let other searches run during the check of large rules ([#80](https://github.com/umxr/primrow/issues/80)) ([ff0a8f5](https://github.com/umxr/primrow/commit/ff0a8f5162f82684d2400ff4404d01df14e8f032))
* **server:** make the first index of a store faster ([#46](https://github.com/umxr/primrow/issues/46)) ([01dbc7b](https://github.com/umxr/primrow/commit/01dbc7b1944b996d3dc52561c3040d78ea533095))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/core bumped to 0.1.0
    * @primrow/search bumped to 0.1.0
    * @primrow/shopify bumped to 0.1.0
