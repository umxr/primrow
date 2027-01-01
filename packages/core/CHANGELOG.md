# Changelog

## [0.2.0](https://github.com/umxr/primrow/compare/core-v0.1.0...core-v0.2.0) (2027-01-01)


### Features

* **shopify:** read and show the plan that a merchant selects in Shopify ([#269](https://github.com/umxr/primrow/issues/269)) ([2eade56](https://github.com/umxr/primrow/commit/2eade560ce6229a7117983c525395deed318a797))
* **shopify:** stop the search of a store without a plan ([#273](https://github.com/umxr/primrow/issues/273)) ([50a1d96](https://github.com/umxr/primrow/commit/50a1d9646a490a04b947fac478385009a72b555e))

## 0.1.0 (2026-12-30)


### Features

* **admin:** add a page for the history of the rules ([#69](https://github.com/umxr/primrow/issues/69)) ([f79e90b](https://github.com/umxr/primrow/commit/f79e90b5ce81dd50dcc3ab543cca01440625c7bd))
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
* **search:** accept word forms and typing errors, and complete words ([#18](https://github.com/umxr/primrow/issues/18)) ([21be43f](https://github.com/umxr/primrow/commit/21be43f4b1c4e850c9916cbba27e35081bb4dccf))
* **search:** index the catalog with no downtime ([#11](https://github.com/umxr/primrow/issues/11)) ([35cc3c4](https://github.com/umxr/primrow/commit/35cc3c44d389bc59d2e31ac299c416e54dde5c95))
* **server:** count the searches of each store for each month ([#194](https://github.com/umxr/primrow/issues/194)) ([e98f461](https://github.com/umxr/primrow/commit/e98f461a75d5c3b4bb5a1431dd9944a8b077af67))
* **server:** end the access of the people and the secret keys with the uninstall ([#173](https://github.com/umxr/primrow/issues/173)) ([12affcd](https://github.com/umxr/primrow/commit/12affcdb5b01f9a18cbeb182d26c7d789925d446))
* **server:** find products by the synonyms of the merchant ([#26](https://github.com/umxr/primrow/issues/26)) ([7d4032d](https://github.com/umxr/primrow/commit/7d4032d52c8a45a447bcde4cf6f23466261f3d99))
* **server:** forget a rare search text after 90 days ([#108](https://github.com/umxr/primrow/issues/108)) ([ad31016](https://github.com/umxr/primrow/commit/ad3101666af8526813e8680de3a6b2ba2f6eb3ea))
* **server:** give a screen the collections, the products and a preview of the draft ([#55](https://github.com/umxr/primrow/issues/55)) ([10f48d4](https://github.com/umxr/primrow/commit/10f48d492f31d6a39d7afca93b76829d5be829d7))
* **server:** give each person a role in the store ([#47](https://github.com/umxr/primrow/issues/47)) ([16a6a0c](https://github.com/umxr/primrow/commit/16a6a0ced73a3b570dad926532c6030cd84be977))
* **server:** keep a maximum number of events for all stores together ([#192](https://github.com/umxr/primrow/issues/192)) ([5ad9d03](https://github.com/umxr/primrow/commit/5ad9d03bc55ed9cf2a4ce9daac0ac7dfd8ea6db6))
* **server:** keep the events of a shopper with consent ([#103](https://github.com/umxr/primrow/issues/103)) ([85a2244](https://github.com/umxr/primrow/commit/85a22442f15ddcc30184d63ea20b0334faa01d0b))
* **server:** let a merchant change the primary language of the store ([#36](https://github.com/umxr/primrow/issues/36)) ([cf49086](https://github.com/umxr/primrow/commit/cf49086d8543b04f53a72be073e281b011a57477))
* **server:** let a person sign in with Google ([#54](https://github.com/umxr/primrow/issues/54)) ([528b3b1](https://github.com/umxr/primrow/commit/528b3b1ae6ce7f93bd489a0fdafbfc4e43d3c8ef))
* **server:** let a person sign in without Shopify ([#51](https://github.com/umxr/primrow/issues/51)) ([4b44a74](https://github.com/umxr/primrow/commit/4b44a74807821df394b6f306c960d2fa0df7473e))
* **server:** let only a person make and delete API keys ([#182](https://github.com/umxr/primrow/issues/182)) ([163f381](https://github.com/umxr/primrow/commit/163f38164f63ff24b90de69b3d86ca34f4ce57a3))
* **server:** let the merchant pin, boost, bury and hide products ([#24](https://github.com/umxr/primrow/issues/24)) ([80c358a](https://github.com/umxr/primrow/commit/80c358affd79b262d3d11b3cc0c1e528ab7fbad3))
* **server:** let the merchant select the filters and group their values ([#23](https://github.com/umxr/primrow/issues/23)) ([a606ee2](https://github.com/umxr/primrow/commit/a606ee240883e3b1c63cd95aff0e7101ee87d7f3))
* **server:** limit the events of a store for each day ([#165](https://github.com/umxr/primrow/issues/165)) ([41662b6](https://github.com/umxr/primrow/commit/41662b66acc452dd035f49d6dca43c9d9d781db7))
* **server:** limit wrong keys and false webhooks for each address ([#168](https://github.com/umxr/primrow/issues/168)) ([447ccf9](https://github.com/umxr/primrow/commit/447ccf91aaef9ff7946f1ae3e6f17208990ecb8e))
* **server:** list the possible filters, and refuse a save on an old version ([#63](https://github.com/umxr/primrow/issues/63)) ([33d7e78](https://github.com/umxr/primrow/commit/33d7e7810f131addb82483b876ab7fc631bb92f5))
* **server:** list the products of a collection ([#17](https://github.com/umxr/primrow/issues/17)) ([b3c77a8](https://github.com/umxr/primrow/commit/b3c77a8aa71546d8c32dd052d0a109a3c5b2432d))
* **server:** record who gave a person a higher role or the sign-in ([#197](https://github.com/umxr/primrow/issues/197)) ([0e8f68c](https://github.com/umxr/primrow/commit/0e8f68c48893a72a0b42214c13205e2380bee8dd))
* **server:** report what the shoppers search and what each search brings ([#105](https://github.com/umxr/primrow/issues/105)) ([233213a](https://github.com/umxr/primrow/commit/233213a8917e523c0c44766ab6c7e43b38b2c89a))
* **server:** search products with an API key ([#16](https://github.com/umxr/primrow/issues/16)) ([94bb893](https://github.com/umxr/primrow/commit/94bb8939e42e4c6bd29cbfeb21fa5761bb56e14e))
* **server:** search with the country of a shopper ([#28](https://github.com/umxr/primrow/issues/28)) ([4411230](https://github.com/umxr/primrow/commit/44112307010a48a17e11a74791fd81ca43a73253))
* **server:** send a signed message for each publication of the rules ([#67](https://github.com/umxr/primrow/issues/67)) ([1449ff8](https://github.com/umxr/primrow/commit/1449ff813d0ac1f4c77d4b7ad1cb931becff936c))
* **server:** show a page for a search text of the merchant ([#27](https://github.com/umxr/primrow/issues/27)) ([220fb5f](https://github.com/umxr/primrow/commit/220fb5fd58cbe9207a935caf96931a8294f1298a))
* **server:** show the state of each store, and send an alert for a problem ([#144](https://github.com/umxr/primrow/issues/144)) ([000db4d](https://github.com/umxr/primrow/commit/000db4de2eba9f290fe7fee9c62dc9e61c5a3a73))
* **server:** start and end a rule at the times of the merchant ([#65](https://github.com/umxr/primrow/issues/65)) ([1ab0ce7](https://github.com/umxr/primrow/commit/1ab0ce7909163499bab159c67e4c953e71f9028d))
* **server:** stop Primrow for one store ([#218](https://github.com/umxr/primrow/issues/218)) ([b86765d](https://github.com/umxr/primrow/commit/b86765db71c3397f1ed7215aa879ce8cf6d4fc59))
* **server:** tell who changed the rules, and bring an old version back with one request ([#64](https://github.com/umxr/primrow/issues/64)) ([96a109b](https://github.com/umxr/primrow/commit/96a109bb2b6f98151fdc811488cb3ddf360cf285))
* **shopify:** delete a store 7 days after the uninstall without shop/redact ([#150](https://github.com/umxr/primrow/issues/150)) ([b0e80ae](https://github.com/umxr/primrow/commit/b0e80aeae286cc18689ea24702b694fb97f610ed))
* **shopify:** import the full catalog in bulk ([#9](https://github.com/umxr/primrow/issues/9)) ([925c2c2](https://github.com/umxr/primrow/commit/925c2c29e9aeb43ff22f7ef770c30e598118626f))
* **shopify:** install the app and keep its access safe ([#7](https://github.com/umxr/primrow/issues/7)) ([7f1eaab](https://github.com/umxr/primrow/commit/7f1eaabc1d6370346d8521d25dcc487b38f9eeae))
* **shopify:** keep the catalog current with webhooks and a regular comparison ([#12](https://github.com/umxr/primrow/issues/12)) ([5dcb1d6](https://github.com/umxr/primrow/commit/5dcb1d6e5c66f8060ae56c83256fb8925617e97f))
* **shopify:** write an order to a collection and keep the order of the merchant ([#91](https://github.com/umxr/primrow/issues/91)) ([37e4eee](https://github.com/umxr/primrow/commit/37e4eee9feadee80b401ad962c61aa14c22f64f9))
* show who invited each person, and name the ones who stay after a removal ([#178](https://github.com/umxr/primrow/issues/178)) ([be4166c](https://github.com/umxr/primrow/commit/be4166c7bb7f500b06daf1f100eedab7a5bcea8f))
* show who made each API key, and tell the keys of a person who leaves ([#174](https://github.com/umxr/primrow/issues/174)) ([1b7e96d](https://github.com/umxr/primrow/commit/1b7e96db12063ee1ecff76638f2617fc72645583))
* **theme:** tell the searches and the clicks with consent ([#104](https://github.com/umxr/primrow/issues/104)) ([6d18061](https://github.com/umxr/primrow/commit/6d1806128469748694803ec59b7ecaeaf5c032ae))
* **webhooks:** show who made each webhook, and name them when a person leaves ([#186](https://github.com/umxr/primrow/issues/186)) ([f7f28c3](https://github.com/umxr/primrow/commit/f7f28c3007ad6f1944091f79e496bdd7f30c49ec))


### Bug Fixes

* **admin:** show the first steps from the start, so that the page does not move ([#146](https://github.com/umxr/primrow/issues/146)) ([f60a909](https://github.com/umxr/primrow/commit/f60a9098e1b060037b34efaef7ee24fd5ce8e387))
* **core:** compare the texts of the reports byte by byte ([#166](https://github.com/umxr/primrow/issues/166)) ([b13c9a1](https://github.com/umxr/primrow/commit/b13c9a1c19c5e313b80cc1494b270135b194f9b9))
* **core:** count the reports of each store in its own transaction ([#185](https://github.com/umxr/primrow/issues/185)) ([a6b6fc9](https://github.com/umxr/primrow/commit/a6b6fc99d5e852b215e84a53c64a9836671e36c3))
* **core:** keep the revenue of a text in ten currencies at most for each day ([#198](https://github.com/umxr/primrow/issues/198)) ([736c153](https://github.com/umxr/primrow/commit/736c1534bffdc9aed6fcf578863c3b08ead3d072))
* **core:** keep the shoppers in their old market while the index accepts nothing ([#110](https://github.com/umxr/primrow/issues/110)) ([6f99a7a](https://github.com/umxr/primrow/commit/6f99a7af6ba463c443cebfc37a6c22cb18d06aa1))
* **server:** read the waiting changes of all stores one time ([#221](https://github.com/umxr/primrow/issues/221)) ([de7262f](https://github.com/umxr/primrow/commit/de7262f09070abc4b69dd9153188b1bcda6c2c9e))
* **shopify:** count a new app for a store only after Shopify confirms it ([#176](https://github.com/umxr/primrow/issues/176)) ([51e4fcc](https://github.com/umxr/primrow/commit/51e4fccd0c131b01482189d8d361f4c152d40f3e))
* **sign-in:** limit the emails of a day, and need the number of proxies ([#209](https://github.com/umxr/primrow/issues/209)) ([cd7e53c](https://github.com/umxr/primrow/commit/cd7e53c2800a9de47ebfb85cffcaec27cdb02ff1))


### Performance Improvements

* **search:** read the next changes while the engine writes ([#74](https://github.com/umxr/primrow/issues/74)) ([740dd39](https://github.com/umxr/primrow/commit/740dd393fc4ab27ace323160198fe9bbdcfb7190))
