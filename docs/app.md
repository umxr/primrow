# Use the app

This page is for the person who operates the shop. You need no code. Open Primrow in the Shopify admin. Do you see no buttons for changes? Then your role is viewer, and [an owner can change it](#people-and-keys).

## First steps

A new store shows the list **First steps** above the views. A check mark shows that a step is complete.

![The list First steps. The catalog is complete, and four steps are open.](pictures/first-steps.png)

1. **The catalog.** Primrow imports your products and collections. You can close the page.
2. **Primrow in your Shopify theme.** Open this part, and use its links to add the products to your theme. See [the guide for the theme](theme.md#show-the-products-in-your-theme).
3. **Show Primrow to your shoppers.** After you save the theme, open the search page of your shop one time.
4. **Publish your first rule.** Click **Select a collection or a search**, and continue with [Merchandising](#merchandising).
5. **Count the orders.** This step is optional. See [Reports](#reports).

**Close this list** removes the list, and it does not come back.

## Merchandising

1. Write a part of the title in **Find a collection**, and click the collection. For a search, write the words of your shoppers in **Search text**, and click **Show**.
2. Select a rule below a product.
3. Look at the list. It is a preview of the new order, and shoppers do not see it.
4. Click **Publish**. Shoppers get the change after 10 seconds at most.

![The collection Summer. Two products are pinned, and a product that is sold out is buried at the end.](pictures/merchandising.png)

| Rule      | What it does                                                                  |
| --------- | ----------------------------------------------------------------------------- |
| **Pin**   | Puts the product first. Change the order with the arrows, or drag the product |
| **Boost** | Puts the product before the usual products, and after the pinned ones         |
| **Bury**  | Puts the product at the end                                                   |
| **Hide**  | Removes the product from this list. It stays in your shop                     |

A rule for a search operates only for this text. The rule for "shirt" does not change the search "linen shirt". A rule does not add products to a collection. For a search, **Pin another product** adds one.

**The draft.** The app saves each change immediately, but shoppers do not see this draft. Your store has only one draft. So **Publish** also sends the changes of other people, of other lists, and of **Synonyms and redirects**.

**The collection pages.** Do your collection pages use the usual product list of your theme? Then open **Order in your Shopify theme**, and click **Show this order in your theme**.

### Move sold out products to the end

1. Select the collection.
2. Go to **Rules for many products**, below the products.
3. Select **Bury**, then **Availability**, then **Sold out**. Click **Add**.
4. Click **Publish**.

The rule also operates for a product that is sold out later. **Vendor**, **Tag** and **Type** operate in the same way.

### Put the new collection first for a sale

A rule cannot select the products of a collection, but it can select a tag. In Shopify, give the products of the new collection one tag, such as `new-in`. Then plan the sale:

1. Select the list that must show them first, such as the collection "Sale". The products must be in this list.
2. Open **Plan a sale**. Write the **Start** and the **End** in the time of your computer. Click **Add the plan**. Primrow saves the plan only after step 3, with its rule.
3. Go to **Rules for many products**. Select **Boost**, then **Tag**, and write `new-in` exactly as in Shopify. Click **Add**.
4. Look at the list. It shows the order at the start of the sale.
5. Click **Publish** before the start.

The plan starts and ends without you. **Time of the rule** shows which rule you change: **Always**, or a plan.

## Synonyms and redirects

A **synonym** helps when shoppers use other words than your titles.

- **The texts mean the same:** write `rucksack, backpack` in **Texts that mean the same**. Each word then also finds the products of the other one.
- **Only one direction:** write `laptop` in **A search for** and `notebook` in **Also finds**. The other direction does not operate.

A **redirect** opens a page in place of a list of products. Write `delivery, shipping costs` in **Search texts** and `/pages/delivery` in **Page**.

Click **Add** after each entry. The entries are in the draft, so click **Publish** at the end.

### Add many entries from a file

1. Open **Add many synonyms from a file** or **Add many redirects from a file**. It shows an example of the table.
2. Make the table in Excel, Numbers or Google Sheets. Save it as a CSV file in UTF-8.
3. Select the file. The page tells how many rows are new, exist already, or have an error.
4. Click the button that adds the rows to the draft. Then click **Publish**.

![A file with two new synonyms and one row with an error](pictures/synonyms.png)

A file only adds entries. To remove an entry, click **Remove** in the list.

## Filters

![The filters Color, Vendor and Price. The filter Color has the group Blue.](pictures/filters.png)

1. Select a filter in **Add a filter**, and click **Add**.
2. Use the arrows to change the order.
3. Click **Save**.

**Filters have no draft.** Shoppers get them after 10 seconds at most.

A group shows some values as one: "Blue" in place of "Navy" and "Light Blue". Open **Groups of Color**, click **Add a group**, write the **Name**, and add each **Value**.

## Reports

![A report of 30 days, with six numbers, a chart of the days, and the most frequent texts](pictures/reports.png)

| Number              | Meaning                                                                    | What to do                                                                              |
| ------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Searches**        | The searches of your shoppers                                              | Examine the most frequent texts first                                                   |
| **Without results** | The searches that found no product                                         | Add a synonym, such as `rucksack, backpack`. If you do not sell this, add a redirect    |
| **Click rate**      | The part of the searches where the shopper opened a product                | If it is low for a text, select this text in **Merchandising**, and pin better products |
| **Cart rate**       | The part of the searches that put a product into the cart                  | If only this one is low, look at the prices and the stock                               |
| **Order rate**      | The part of the searches that led to an order                              | Compare it with a different time                                                        |
| **Revenue**         | The money for products that a shopper opened from a search or a suggestion | Do not compare it with all orders in Shopify                                            |

Each week, select **Without results** in **Texts** to see only the texts that found nothing. The numbers have only the shoppers who permit the analytics. A new search is in the report after some minutes.

The cart, the orders and the revenue stay at zero until you click **Count the cart and the orders**, at the end of this view. Shopify then asks you for a permission.

## History

Each click on **Publish** makes a version. Open **Changes** to see what is different from the version before it.

![Two versions. The page asks for a second click before the old version comes back.](pictures/history.png)

To go back to an old version:

1. Find the version, and click **Bring version … back**.
2. Read the message. It tells if you lose changes that nobody published.
3. Click **Confirm: bring version … back**. To stop, click **Keep the rules**.

Primrow keeps 100 versions. A change that nobody published also uses a number, so some numbers are not in the list. The filters have no history.

## People and keys

| Role       | What the person can do                                                         |
| ---------- | ------------------------------------------------------------------------------ |
| **viewer** | Read all views                                                                 |
| **editor** | Also change and publish the rules, the synonyms, the redirects and the filters |
| **owner**  | Also change the roles, invite people, and make and delete keys                 |

The first person who opens the app is an owner, and so is the owner of the Shopify account. Each other person starts as an editor. To change this, an owner selects a different **Role**, and clicks **Save**.

**Invite a person without Shopify.** An owner writes the **Email**, selects a **Role**, and clicks **Invite**. Primrow sends no invitation, so give the person the address that the page shows. The form is there only when your server has [the sign-in without Shopify](people.md#sign-in-without-shopify).

When a person leaves your company, remove the check mark in **Sign-in without Shopify**, and click **Save**. For a person with the mark **Invited**, click **Remove**.

**API keys** connect Primrow to a storefront or a program. For a Shopify theme, Primrow makes the key `Theme` itself. Do not delete it. When a developer asks you for a key, an owner writes a **Name**, selects the **Type**, and clicks **Create key**:

- **Public:** for the pages of your own storefront. All people can read it there, and it can only search and send events.
- **Secret:** only for the server of your developer. It can change your rules and your keys, so protect it as a password. Primrow shows it only one time. If you lose it, delete it and make a new one.

## If something is wrong

- **Shoppers do not see your change.** Click **Publish**. If only a collection page is wrong, read **The collection pages** in [Merchandising](#merchandising).
- **A product is not in the list.** Look at **Hidden products** and **Pinned, but not in this list**, below the products. In Shopify, the product must be active, in the Online Store, and in the market.
- **"A different person changed the rules at the same time."** Your last change is not saved. Look at the new list, then make the change again.
- **The report is empty.** Complete the [first steps](#first-steps). Without the consent in your cookie banner, Primrow does not count a shopper.
- **"The search engine of Primrow does not operate."** Your theme shows the products of Shopify in that time. Tell the person who operates the server.
- **"The database of Primrow does not operate."** You cannot save your work. Shoppers can search for one hour at most, so tell the person who operates the server immediately.
- **"The server does not answer."** Your theme then shows the products of Shopify. Load the page again after some minutes. If the message stays, tell the person who operates the server.
