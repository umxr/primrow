# Filters

These parameters operate in the requests for [a search and a collection](api.md):

| Parameter                                            | A product must have                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| `filter.vendor`, `filter.type`, `filter.tag`         | This vendor, product type or tag                                    |
| `filter.option.<name>`                               | This value of an option: `filter.option.Color=Red`                  |
| `filter.price.min`, `filter.price.max`               | A price in this range, in the market of the shopper                 |
| `filter.available=true`                              | A variant that a shopper can buy                                    |
| `filter.metafield.<key>`                             | This value in a metafield: `filter.metafield.custom.material=Linen` |
| `filter.number.<key>.min`, `filter.number.<key>.max` | A number in this range in a metafield                               |

- Repeat a filter to accept more than one value: `filter.option.Color=Red&filter.option.Color=Blue`. A product must match all different filters.
- One variant must match all filters for options, price and availability. With `Color=Red` and `Size=M`, a product with a red S and a blue M is not in the answer.
- A value is the exact text in the default language of the store, also when `locale` is a different language. Thus one address operates in each language. When the merchant changes the default language of the store, the next import changes these values. Then change the filters in your links, in the rules, and in the list and the groups that you saved with `PUT /v1/filters`.
- A request can have 10 filters and 50 values. A filter that does not exist gives the status 400.
- `sort` by price uses the lowest price of the product, not the price of the variant that the filters found.

## Values and counts for the filters

`count` asks for the values of a filter, with the number of products. Repeat it for each filter, 10 at most: `count=option.Color&count=price`. The names are `vendor`, `type`, `tag`, `available`, `price`, `option.<name>`, `metafield.<key>` and `number.<key>`. The answer then also has `filters`, in the same order:

```json
{
  "filters": [
    {
      "filter": "filter.option.Color",
      "label": "Couleur",
      "values": [
        { "value": "Red", "label": "Rouge", "count": 12 },
        { "value": "Blue", "label": "Bleu", "count": 7 }
      ]
    },
    { "filter": "filter.price", "min": 5, "max": 80 }
  ]
}
```

- Show `label` to the shopper, and send `value` with the parameter in `filter`. The label is in the language of `locale`.
- `count` is the number of products that the shopper gets with this value and with all other filters. The selected values of the same filter do not change it. Thus the shopper sees that Blue has 7 products, also after a click on Red.
- The value with the most products is first. A filter gives 100 values at most, and also each selected value.
- `price` and `number.<key>` give the lowest and the highest number. They are absent when no product has one.
- Ask only for the filters that you show, because each count makes the search slower.

## Select the filters of the storefront, and group their values

Save the filters that your storefront shows, in their order. A merchant does this in the app, on the page [**Filters**](app.md#filters). A program uses a [secret key](api.md). A filter can have groups. This group makes one value "Blue" of three colors:

```sh
curl -X PUT http://localhost:3000/v1/filters \
  -H "Authorization: Bearer sk_..." -H "Content-Type: application/json" \
  -d '{ "filters": [
    { "name": "option.Color", "groups": [
      { "value": "Blue", "labels": { "fr": "Bleu" }, "values": ["Navy", "Sky"] }
    ] },
    { "name": "price" }
  ] }'
```

- `count=store` then gives these filters in this order. You can change the filters without a change of the storefront.
- The groups operate in each search and collection. `filter.option.Color=Blue` finds products with Navy, Sky or Blue. The counts have Blue and not its values, and a product with Navy and Sky counts one time.
- A group always contains the products whose value is its name.
- A price, a number and `available` cannot have groups.
- A filter gives the 100 values with the most products, and a group is one of these values. Thus a group with few products can be absent.
- A request replaces all filters. `GET /v1/filters` reads them. A change is visible in less than 10 seconds and needs no new index.
- `GET /v1/filters/available` lists the names that you can use, with the options and the metafields of your products. A metafield stays in this list for some time after its last product is gone. When your products can have more options than the list, the answer has `partial`, and you can also use names that are not in the list.
- The answers have `version`. Send it as `basedOn` when you save, and the server refuses the request with status 409 if a different person changed the filters after you read them. The server ignores `version` in a request.
- A store can have 25 filters. A filter can have 50 groups, and 500 values in all its groups. The store can have 100 groups.
