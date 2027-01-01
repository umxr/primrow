# Changelog

## [0.1.1](https://github.com/umxr/primrow/compare/search-v0.1.0...search-v0.1.1) (2027-01-01)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/core bumped to 0.2.0

## 0.1.0 (2026-12-30)


### Features

* **admin:** let a merchandiser give the products of a list their places ([#59](https://github.com/umxr/primrow/issues/59)) ([bbd9416](https://github.com/umxr/primrow/commit/bbd941619484895b8c9a8d2ba719ce579a21826a))
* **rules:** select the products of a collection in a rule ([#184](https://github.com/umxr/primrow/issues/184)) ([8892a8a](https://github.com/umxr/primrow/commit/8892a8a448a06b7b5af5c743f5ac3419fc8e43df))
* **search:** accept an incomplete last word ([#99](https://github.com/umxr/primrow/issues/99)) ([74d3693](https://github.com/umxr/primrow/commit/74d3693601531c2283a70bb9ba9f2524c1e03b91))
* **search:** accept word forms and typing errors, and complete words ([#18](https://github.com/umxr/primrow/issues/18)) ([21be43f](https://github.com/umxr/primrow/commit/21be43f4b1c4e850c9916cbba27e35081bb4dccf))
* **search:** count the products of each filter value ([#22](https://github.com/umxr/primrow/issues/22)) ([b2733ac](https://github.com/umxr/primrow/commit/b2733ac66dd61e33d7fc1f3749633f81f401062b))
* **search:** filter products by each source, for the same variant ([#20](https://github.com/umxr/primrow/issues/20)) ([7811116](https://github.com/umxr/primrow/commit/78111161582d9c3920e8662349a16cbe7f15889f))
* **search:** find a number with its letters in both spellings ([#32](https://github.com/umxr/primrow/issues/32)) ([a6aee0f](https://github.com/umxr/primrow/commit/a6aee0fa69f7a45ce12fae6b25220794d16ec874))
* **search:** find products in German ([#126](https://github.com/umxr/primrow/issues/126)) ([ed99da5](https://github.com/umxr/primrow/commit/ed99da55143c58470b66879f4cee9d330d21a46e))
* **search:** find the products with the most words of a sentence ([#33](https://github.com/umxr/primrow/issues/33)) ([65c99e0](https://github.com/umxr/primrow/commit/65c99e068a21a16f8d13c7121333c4e3254d7cb2))
* **search:** index the catalog with no downtime ([#11](https://github.com/umxr/primrow/issues/11)) ([35cc3c4](https://github.com/umxr/primrow/commit/35cc3c44d389bc59d2e31ac299c416e54dde5c95))
* **search:** show a type of product before its accessories ([#35](https://github.com/umxr/primrow/issues/35)) ([1da9779](https://github.com/umxr/primrow/commit/1da9779df25b77af0badb991a7f1160e54ee1d49))
* **server:** find products by the synonyms of the merchant ([#26](https://github.com/umxr/primrow/issues/26)) ([7d4032d](https://github.com/umxr/primrow/commit/7d4032d52c8a45a447bcde4cf6f23466261f3d99))
* **server:** give a screen the collections, the products and a preview of the draft ([#55](https://github.com/umxr/primrow/issues/55)) ([10f48d4](https://github.com/umxr/primrow/commit/10f48d492f31d6a39d7afca93b76829d5be829d7))
* **server:** let a merchant change the primary language of the store ([#36](https://github.com/umxr/primrow/issues/36)) ([cf49086](https://github.com/umxr/primrow/commit/cf49086d8543b04f53a72be073e281b011a57477))
* **server:** let the merchant pin, boost, bury and hide products ([#24](https://github.com/umxr/primrow/issues/24)) ([80c358a](https://github.com/umxr/primrow/commit/80c358affd79b262d3d11b3cc0c1e528ab7fbad3))
* **server:** let the merchant select the filters and group their values ([#23](https://github.com/umxr/primrow/issues/23)) ([a606ee2](https://github.com/umxr/primrow/commit/a606ee240883e3b1c63cd95aff0e7101ee87d7f3))
* **server:** list the possible filters, and refuse a save on an old version ([#63](https://github.com/umxr/primrow/issues/63)) ([33d7e78](https://github.com/umxr/primrow/commit/33d7e7810f131addb82483b876ab7fc631bb92f5))
* **server:** list the products of a collection ([#17](https://github.com/umxr/primrow/issues/17)) ([b3c77a8](https://github.com/umxr/primrow/commit/b3c77a8aa71546d8c32dd052d0a109a3c5b2432d))
* **server:** search products with an API key ([#16](https://github.com/umxr/primrow/issues/16)) ([94bb893](https://github.com/umxr/primrow/commit/94bb8939e42e4c6bd29cbfeb21fa5761bb56e14e))
* **server:** search with the country of a shopper ([#28](https://github.com/umxr/primrow/issues/28)) ([4411230](https://github.com/umxr/primrow/commit/44112307010a48a17e11a74791fd81ca43a73253))
* **server:** share the search engine between stores and shoppers ([#21](https://github.com/umxr/primrow/issues/21)) ([f745913](https://github.com/umxr/primrow/commit/f7459135da42b761675c3d9a35304b41e1c3dabd))
* **server:** show the state of each store, and send an alert for a problem ([#144](https://github.com/umxr/primrow/issues/144)) ([000db4d](https://github.com/umxr/primrow/commit/000db4de2eba9f290fe7fee9c62dc9e61c5a3a73))


### Bug Fixes

* **admin:** show a lost permission in the collection immediately ([#161](https://github.com/umxr/primrow/issues/161)) ([61a1e89](https://github.com/umxr/primrow/commit/61a1e898beadb0c7336894d77ab1c507af578438))
* **admin:** tell what to do when a file or the filters are too large ([#160](https://github.com/umxr/primrow/issues/160)) ([53ff7f4](https://github.com/umxr/primrow/commit/53ff7f4fa808f9594c6568df102bf50d204fb4a4))
* **search:** complete a number with its unit ([#41](https://github.com/umxr/primrow/issues/41)) ([0616f52](https://github.com/umxr/primrow/commit/0616f52b6eb845bb5fbb8b4b1db6e941753a1938))
* **search:** find a bag, a moth and long sleeves in German ([#225](https://github.com/umxr/primrow/issues/225)) ([07fd13e](https://github.com/umxr/primrow/commit/07fd13e97b7c01bb79d7c5ec728f1619bd65b6f8))
* **search:** keep the live index current while the engine cannot make a new one ([#13](https://github.com/umxr/primrow/issues/13)) ([0ce20dd](https://github.com/umxr/primrow/commit/0ce20dd56966555c8741d8ebc91fb97d0a89b59d))
* **search:** search again when the engine is too busy for a moment ([#73](https://github.com/umxr/primrow/issues/73)) ([259e073](https://github.com/umxr/primrow/commit/259e07352e1923c5bf596d4f5ae09cc81a9e74d0))
* **server:** limit the parts of a synonym ([#30](https://github.com/umxr/primrow/issues/30)) ([3aeffec](https://github.com/umxr/primrow/commit/3aeffeca8a9305bb425a71f1d75b926fe160c456))


### Performance Improvements

* **search:** find the products with the most words in less time ([#37](https://github.com/umxr/primrow/issues/37)) ([9265bb6](https://github.com/umxr/primrow/commit/9265bb679802c115e3d6b5bb2513d7c3541ec9d8))
* **search:** read the next changes while the engine writes ([#74](https://github.com/umxr/primrow/issues/74)) ([740dd39](https://github.com/umxr/primrow/commit/740dd393fc4ab27ace323160198fe9bbdcfb7190))
* **search:** write each product of a new store one time ([#45](https://github.com/umxr/primrow/issues/45)) ([7e40f5e](https://github.com/umxr/primrow/commit/7e40f5e6ab085f0e3a49876303dbbd96975e2a9e))
* **search:** write the first index of a system faster ([#48](https://github.com/umxr/primrow/issues/48)) ([5c33844](https://github.com/umxr/primrow/commit/5c338440873a78442f794a41b897ca94e931669d))
* **server:** let other searches run during the check of large rules ([#80](https://github.com/umxr/primrow/issues/80)) ([ff0a8f5](https://github.com/umxr/primrow/commit/ff0a8f5162f82684d2400ff4404d01df14e8f032))
* **server:** make the first index of a store faster ([#46](https://github.com/umxr/primrow/issues/46)) ([01dbc7b](https://github.com/umxr/primrow/commit/01dbc7b1944b996d3dc52561c3040d78ea533095))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @primrow/core bumped to 0.1.0
