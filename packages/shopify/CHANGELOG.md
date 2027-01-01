# Changelog

## [0.2.0](https://github.com/umxr/primrow/compare/shopify-v0.1.1...shopify-v0.2.0) (2027-01-01)


### Features

* **shopify:** read and show the plan that a merchant selects in Shopify ([#269](https://github.com/umxr/primrow/issues/269)) ([2eade56](https://github.com/umxr/primrow/commit/2eade560ce6229a7117983c525395deed318a797))
* **shopify:** stop the search of a store without a plan ([#273](https://github.com/umxr/primrow/issues/273)) ([50a1d96](https://github.com/umxr/primrow/commit/50a1d9646a490a04b947fac478385009a72b555e))


### Bug Fixes

* **shopify:** tell about each stop in the app, and make a stop the same for each key ([#276](https://github.com/umxr/primrow/issues/276)) ([da7c107](https://github.com/umxr/primrow/commit/da7c1074955810c07a0410da5df109dcaa327bd8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/core bumped to 0.2.0

## [0.1.1](https://github.com/umxr/primrow/compare/shopify-v0.1.0...shopify-v0.1.1) (2026-12-30)


### Bug Fixes

* **admin:** show the catalog when the first import ends ([#237](https://github.com/umxr/primrow/issues/237)) ([42b8b72](https://github.com/umxr/primrow/commit/42b8b72c69b20d7e1d5f73f0a2226f59d2687bc6))

## 0.1.0 (2026-12-30)


### Features

* **admin:** give a collection in the Shopify theme the order of the rules ([#93](https://github.com/umxr/primrow/issues/93)) ([0138041](https://github.com/umxr/primrow/commit/0138041202a270ce3020ef2c43319ccd710e42fe))
* **admin:** show a new merchant the first steps ([#142](https://github.com/umxr/primrow/issues/142)) ([91561d1](https://github.com/umxr/primrow/commit/91561d1bd4f5737658cb04c039629cbcedcaf21b))
* **admin:** tell if the theme is connected, and open the theme editor ([#100](https://github.com/umxr/primrow/issues/100)) ([2d53791](https://github.com/umxr/primrow/commit/2d53791c4e83caf9c9b49dd87a6477326c446f06))
* **rules:** select the products of a collection in a rule ([#184](https://github.com/umxr/primrow/issues/184)) ([8892a8a](https://github.com/umxr/primrow/commit/8892a8a448a06b7b5af5c743f5ac3419fc8e43df))
* **search:** index the catalog with no downtime ([#11](https://github.com/umxr/primrow/issues/11)) ([35cc3c4](https://github.com/umxr/primrow/commit/35cc3c44d389bc59d2e31ac299c416e54dde5c95))
* **server:** end the access of the people and the secret keys with the uninstall ([#173](https://github.com/umxr/primrow/issues/173)) ([12affcd](https://github.com/umxr/primrow/commit/12affcdb5b01f9a18cbeb182d26c7d789925d446))
* **server:** give each person a role in the store ([#47](https://github.com/umxr/primrow/issues/47)) ([16a6a0c](https://github.com/umxr/primrow/commit/16a6a0ced73a3b570dad926532c6030cd84be977))
* **server:** let a merchant change the primary language of the store ([#36](https://github.com/umxr/primrow/issues/36)) ([cf49086](https://github.com/umxr/primrow/commit/cf49086d8543b04f53a72be073e281b011a57477))
* **server:** let a person sign in without Shopify ([#51](https://github.com/umxr/primrow/issues/51)) ([4b44a74](https://github.com/umxr/primrow/commit/4b44a74807821df394b6f306c960d2fa0df7473e))
* **server:** limit the events of a store for each day ([#165](https://github.com/umxr/primrow/issues/165)) ([41662b6](https://github.com/umxr/primrow/commit/41662b66acc452dd035f49d6dca43c9d9d781db7))
* **server:** limit wrong keys and false webhooks for each address ([#168](https://github.com/umxr/primrow/issues/168)) ([447ccf9](https://github.com/umxr/primrow/commit/447ccf91aaef9ff7946f1ae3e6f17208990ecb8e))
* **server:** list the products of a collection ([#17](https://github.com/umxr/primrow/issues/17)) ([b3c77a8](https://github.com/umxr/primrow/commit/b3c77a8aa71546d8c32dd052d0a109a3c5b2432d))
* **server:** search products with an API key ([#16](https://github.com/umxr/primrow/issues/16)) ([94bb893](https://github.com/umxr/primrow/commit/94bb8939e42e4c6bd29cbfeb21fa5761bb56e14e))
* **server:** search with the country of a shopper ([#28](https://github.com/umxr/primrow/issues/28)) ([4411230](https://github.com/umxr/primrow/commit/44112307010a48a17e11a74791fd81ca43a73253))
* **server:** send a signed message for each publication of the rules ([#67](https://github.com/umxr/primrow/issues/67)) ([1449ff8](https://github.com/umxr/primrow/commit/1449ff813d0ac1f4c77d4b7ad1cb931becff936c))
* **server:** show the state of each store, and send an alert for a problem ([#144](https://github.com/umxr/primrow/issues/144)) ([000db4d](https://github.com/umxr/primrow/commit/000db4de2eba9f290fe7fee9c62dc9e61c5a3a73))
* **server:** stop Primrow for one store ([#218](https://github.com/umxr/primrow/issues/218)) ([b86765d](https://github.com/umxr/primrow/commit/b86765db71c3397f1ed7215aa879ce8cf6d4fc59))
* **shopify:** delete a store 7 days after the uninstall without shop/redact ([#150](https://github.com/umxr/primrow/issues/150)) ([b0e80ae](https://github.com/umxr/primrow/commit/b0e80aeae286cc18689ea24702b694fb97f610ed))
* **shopify:** follow each change of a fixed market price ([#14](https://github.com/umxr/primrow/issues/14)) ([5fbf39c](https://github.com/umxr/primrow/commit/5fbf39cd36fabdf95690f69fbbe2fade09847f95))
* **shopify:** give the theme the address of the server and a public key ([#87](https://github.com/umxr/primrow/issues/87)) ([2820ee9](https://github.com/umxr/primrow/commit/2820ee94b782a2ac5a13379c368c3ca8b700419a))
* **shopify:** import the full catalog in bulk ([#9](https://github.com/umxr/primrow/issues/9)) ([925c2c2](https://github.com/umxr/primrow/commit/925c2c29e9aeb43ff22f7ef770c30e598118626f))
* **shopify:** install the app and keep its access safe ([#7](https://github.com/umxr/primrow/issues/7)) ([7f1eaab](https://github.com/umxr/primrow/commit/7f1eaabc1d6370346d8521d25dcc487b38f9eeae))
* **shopify:** keep the catalog current with webhooks and a regular comparison ([#12](https://github.com/umxr/primrow/issues/12)) ([5dcb1d6](https://github.com/umxr/primrow/commit/5dcb1d6e5c66f8060ae56c83256fb8925617e97f))
* **shopify:** keep the order of a collection on Shopify equal to the rules ([#92](https://github.com/umxr/primrow/issues/92)) ([b756a4e](https://github.com/umxr/primrow/commit/b756a4e57d1e5ae39b7cf45742061cc064c01c29))
* **shopify:** let large collections wait in a queue ([#15](https://github.com/umxr/primrow/issues/15)) ([68997ed](https://github.com/umxr/primrow/commit/68997ed7904c13b1c9176bb927c02a7ff18344fe))
* **shopify:** write an order to a collection and keep the order of the merchant ([#91](https://github.com/umxr/primrow/issues/91)) ([37e4eee](https://github.com/umxr/primrow/commit/37e4eee9feadee80b401ad962c61aa14c22f64f9))
* **theme:** count the cart and the orders with a web pixel ([#107](https://github.com/umxr/primrow/issues/107)) ([425f10d](https://github.com/umxr/primrow/commit/425f10df196af5c13ec0aef15dbcca4e5f9d60f3))


### Bug Fixes

* **admin:** show the first steps from the start, so that the page does not move ([#146](https://github.com/umxr/primrow/issues/146)) ([f60a909](https://github.com/umxr/primrow/commit/f60a9098e1b060037b34efaef7ee24fd5ce8e387))
* **admin:** tell what to do when a file or the filters are too large ([#160](https://github.com/umxr/primrow/issues/160)) ([53ff7f4](https://github.com/umxr/primrow/commit/53ff7f4fa808f9594c6568df102bf50d204fb4a4))
* **server:** delete a closed store with the guide, and tell each new time of a deletion ([#169](https://github.com/umxr/primrow/issues/169)) ([73ee799](https://github.com/umxr/primrow/commit/73ee7991c57213a049b1fe060dba95f62469db5d))
* **server:** read the waiting changes of all stores one time ([#221](https://github.com/umxr/primrow/issues/221)) ([de7262f](https://github.com/umxr/primrow/commit/de7262f09070abc4b69dd9153188b1bcda6c2c9e))
* **shopify:** always leave places for products when many shops have slow collections ([#193](https://github.com/umxr/primrow/issues/193)) ([19f41eb](https://github.com/umxr/primrow/commit/19f41eb5ffeb532e6b185d24277a166af31de25f))
* **shopify:** count a new app for a store only after Shopify confirms it ([#176](https://github.com/umxr/primrow/issues/176)) ([51e4fcc](https://github.com/umxr/primrow/commit/51e4fccd0c131b01482189d8d361f4c152d40f3e))
* **shopify:** count each order one time when a store has two apps ([#200](https://github.com/umxr/primrow/issues/200)) ([96c702e](https://github.com/umxr/primrow/commit/96c702e15de5c99e38f9d5b78dcfed69a21862cc))
* **shopify:** do not trust an old check of a collection order ([#94](https://github.com/umxr/primrow/issues/94)) ([03f63c1](https://github.com/umxr/primrow/commit/03f63c10e49d8934b76441d65ec1c5d128e4649c))
* **shopify:** end the access of a store only when Shopify confirms the uninstall ([#208](https://github.com/umxr/primrow/issues/208)) ([d2eaa6c](https://github.com/umxr/primrow/commit/d2eaa6c5c2f37734f935df3599c2fc33657a45a1))
* **shopify:** find settings that changed during an import directly after it ([#81](https://github.com/umxr/primrow/issues/81)) ([b60003d](https://github.com/umxr/primrow/commit/b60003d5498bd06783d5444cf41c1567bfb23026))
* **shopify:** keep a store for 14 days also when Shopify refuses a different opening first ([#181](https://github.com/umxr/primrow/issues/181)) ([eaf0d48](https://github.com/umxr/primrow/commit/eaf0d481381876812e2e1549638aabe6c0a50751))
* **shopify:** leave no pixel when the count ends during a comparison ([#223](https://github.com/umxr/primrow/issues/223)) ([7dce6b7](https://github.com/umxr/primrow/commit/7dce6b70e482f3512b8d93d55f3d1c88e2ad78cb))
* **shopify:** name the store in the log, and tell about an app without settings ([#217](https://github.com/umxr/primrow/issues/217)) ([95c035e](https://github.com/umxr/primrow/commit/95c035e262ebc8bb1a619eaa615b453d00556927))
* **shopify:** protect the catalog when an import refuses many products ([#34](https://github.com/umxr/primrow/issues/34)) ([2c94a68](https://github.com/umxr/primrow/commit/2c94a68968fff66e9784cd38cb9e932550f61c43))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/core bumped to 0.1.0
