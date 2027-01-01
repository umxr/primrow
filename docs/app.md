# Use the app

This page is for the person who operates the shop. You need no code. Open Primrow in the Shopify admin. Do you see no buttons for changes? Then your role is viewer, and [an owner can change it](#people-and-keys).

## First steps

A new store shows the list **First steps** above the views. A check mark shows that a step is complete.

![The list First steps. The catalog is complete, and four steps are open.](pictures/first-steps.png)

1. **The catalog.** Primrow imports your products and collections. You can close the page.
2. **Primrow in your Shopify theme.** See [Add Primrow to your theme](#add-primrow-to-your-theme).
3. **Show Primrow to your shoppers.** After you save the theme, open the search page of your shop one time. Did you install Primrow from the Shopify App Store? Then first click **Select a plan** in this step. [Your plan](#your-plan) tells more. Without a plan, the theme shows the products of Shopify, and this is correct.
4. **Publish your first rule.** Click **Select a collection or a search**, and continue with [Merchandising](#merchandising).
5. **Count the orders.** This step is optional. See [Reports](#reports).

**Close this list** removes the list only for you, and it does not come back.

### Add Primrow to your theme

Open **Primrow in your Shopify theme**. Each link opens the theme editor for the theme that your shoppers see. Shoppers see nothing new before you save there.

1. Click **Add the products to the search page**. The editor opens with the block **Products and filters**.
2. Hide the product list of the theme on this page: point to it on the left side, and click the eye. In the themes Dawn and Horizon, its name is **Search results**. If you do not hide it, shoppers see two lists.
3. Click **Save** in the editor.
4. Do the same with **Add the products to the collection pages**. The name of the product list is **Product grid** in Dawn, and **Collection** in Horizon.
5. Click **Turn on the search suggestions**, and save. In the themes Dawn and Horizon, they take the place of the suggestions of the theme. Do you see two lists below the search field in a different theme? Then turn off the suggestions of the theme.

Click each link for the products only one time, because each click adds one more block. Did this theme have Primrow before? Then [turn Primrow on again](#turn-primrow-on-again).

Does the app show **not connected yet**? This is usual after the installation. The connection comes approximately 5 minutes after the import, and the blocks show the products of Shopify until then. If a different problem occurs, the message tells what to do.

### Your theme is too old

Does the editor open without the block **Products and filters**? Then your theme is probably from before 2021, such as Debut. It has no **Add section** on the search page, and Shopify shows no message about this. With such a theme:

- **Operates:** the search suggestions, and [the order of your rules on the usual collection pages](#the-usual-collection-pages-of-your-theme).
- **Does not operate:** the products and the filters of Primrow on the search page and on the collection pages.

To use all of Primrow, change to a newer theme. Shopify calls such a theme "Online Store 2.0". You can try it first: add the theme in **Online Store** > **Themes**, and open its editor without **Publish**. The links in Primrow open your old theme, so add the block yourself: on the search page and on a collection page, click **Add section** > **Apps** > **Products and filters**.

## Merchandising

1. Write a part of the title in **Find a collection**, and click the collection. For a search, write the words of your shoppers in **Search text**, and click **Show**.
2. Select a rule below a product.
3. Look at the list. It is a preview of the new order, and shoppers do not see it.
4. Click **Publish**. Shoppers get the change after 10 seconds at most. If you did not add Primrow to the collection pages, read [The usual collection pages of your theme](#the-usual-collection-pages-of-your-theme).

![The collection Summer. Two products are pinned, and a product that is sold out is buried at the end.](pictures/merchandising.png)

| Rule      | What it does                                                                  |
| --------- | ----------------------------------------------------------------------------- |
| **Pin**   | Puts the product first. Change the order with the arrows, or drag the product |
| **Boost** | Puts the product before the usual products, and after the pinned ones         |
| **Bury**  | Puts the product at the end                                                   |
| **Hide**  | Removes the product from this list of Primrow. It stays in your shop          |

A rule for a search operates only for this text. The rule for "shirt" does not change the search "linen shirt". A rule does not add products to a collection. For a search, **Pin another product** adds one.

**The draft.** The app saves each change immediately, but shoppers do not see this draft. Your store has only one draft. So **Publish** also sends the changes of other people, of other lists, of **Synonyms and redirects**, and of **Filters**.

**To undo a rule,** select **No rule** below the product. For a hidden product, click **Show** in **Hidden products**. For a rule for many products, click **Remove**. For a rule of a sale, first select its plan in **Time of the rule**. Then click **Publish**.

**Market.** You see this field when your store has more than one market. It selects the prices and the products of the preview.

### Make a rule for one market

A rule usually operates in all markets. To put different products first in one market:

1. Select the list, and select the market in **Market**.
2. In **Who gets the rule**, select **Only** with the name of this market.
3. Give the products their place. The page saves these changes only for this market.
4. Click **Publish**.

The shoppers of this market get this rule and also the rule for all markets. Where the two pin products, the products of this market are first. When the rule for all markets hides a product, the rule for one market cannot show it again. A sale for all markets is before the usual rule of one market.

- **Plan a sale** also operates here. The plan is then only for this market.
- To change the rule for all markets again, select **All markets**.
- To remove the rule of the market, undo each of its actions.
- The usual product list of your Shopify theme does not get this rule, because Shopify has one order for all markets.
- A program can make [one rule for more than one market](rules.md#make-a-rule-for-some-markets). The page shows this rule, but cannot change it.

### The usual collection pages of your theme

Do your collection pages show the usual product list of your theme, and not the block of Primrow? This list does not know your rules. Primrow can change its order in Shopify, for one collection at a time:

1. Select the collection, and open **Order in your Shopify theme**.
2. Click **Show this order in your theme**. Shopify asks you for a permission the first time.

**This click changes your shop immediately,** without **Publish**. The page then has the order of the rules that you published last.

- After each **Publish**, and after an old version comes back, the new order is usually there in less than a minute.
- A hidden product stays on the page, in the last place.
- The order is the same in all markets.
- When you move a product by hand in Shopify, Primrow puts it back.

To stop, click **Give the old order back**. Do this for each collection before you uninstall the app, because Primrow cannot do it after that. **Collections that Primrow sorts in your theme** names them, and the number must then be 0.

### Move sold out products to the end

1. Select the collection.
2. Go to **Rules for many products**, below the products.
3. Select **Bury**, then **Availability**, then **Sold out**. Click **Add**.
4. Click **Publish**.

The rule also operates for a product that is sold out later. But a pinned product keeps its place when it is sold out. The rule is only for this collection, so do the steps for each collection. **Vendor**, **Tag**, **Type** and **Collection** operate in the same way.

### Put the new collection first for a sale

In this example, the products of the collection "New in" come first in the collection "Sale":

1. Select the list that must show them first, here the collection "Sale". A rule does not add products to a collection, so the products must also be in "Sale".
2. Open **Plan a sale**. Write the **Start** and the **End** in the time of your computer. Click **Add the plan**. Primrow saves the plan only after step 3, with its rule.
3. Go to **Rules for many products**. Select **Boost**, then **Collection**. Write a part of the title "New in", and click the collection. This adds the rule.
4. Look at the list. It shows the order at the start of the sale. Products that you pinned in **Always** are still before the new collection. To put a new product before them, pin it in this plan.
5. Click **Publish** before the start.

The rule follows the collection. When you add a product to "New in" in Shopify, it also gets the rule. When you remove a product, it loses the rule. How fast this is depends on the collection:

- **You add the product to the collection yourself:** the rule usually follows in some seconds.
- **Shopify adds the product, because the collection has conditions such as a tag:** Shopify itself needs time for this. In our tests, it usually took 30 to 45 seconds. Shopify gives no promise, so do not make this change in the last minute before a sale. Primrow usually follows some seconds after Shopify.

It takes longer when you change many products at the same time, or when a collection has thousands of products.

Did a person delete the collection in Shopify, or remove it from the Online Store? Then the rule does nothing for it, and shoppers see the usual order. The app shows a warning at the rule.

The plan starts and ends without you. **Time of the rule** shows which rule you change: **Always**, or a plan.

To change or stop a sale, select its plan in **Time of the rule**. Click **Change the times**, write the new times, and click **Save the times**. Or click **Remove the plan** and then **Confirm: remove the plan**. Then click **Publish**.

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
3. Look at the values below each filter. Shoppers get these values after the publication.
4. Click **Publish**. Shoppers get the change after 10 seconds at most.

A group shows some values as one: "Blue" in place of "Navy" and "Light Blue". Open **Groups of Color**, write the **Name** and the first **Value**, and click **Add group**. Then add each other **Value** to the group. Click **Publish** at the end.

## Reports

![A report of 30 days, with six numbers, a chart of the days, the most frequent texts, and the use of the store in three months](pictures/reports.png)

| Number              | Meaning                                                                    | What to do                                                                              |
| ------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Searches**        | The searches of your shoppers                                              | Examine the most frequent texts first                                                   |
| **Without results** | The searches that found no product                                         | Add a synonym, such as `rucksack, backpack`. If you do not sell this, add a redirect    |
| **Click rate**      | The part of the searches where the shopper opened a product                | If it is low for a text, select this text in **Merchandising**, and pin better products |
| **Cart rate**       | The part of the searches that put a product into the cart                  | If only this one is low, look at the prices and the stock                               |
| **Order rate**      | The part of the searches that led to an order                              | Compare it with a different time                                                        |
| **Revenue**         | The money for products that a shopper opened from a search or a suggestion | Do not compare it with all orders in Shopify                                            |

Each week, select **Without results** in **Texts** to see only the texts that found nothing. A text stays there after you add a synonym for it, because the old searches still count. To see if the synonym operates, search the text in your shop.

The numbers have only the shoppers who permit the analytics. A new search is in the report after some minutes.

**Use of your store** has different numbers: each page that Primrow gave to any shopper, for each month. [The guide](reports.md#see-how-much-your-store-uses-primrow) tells what counts.

### Your plan

If your store has a plan, the end of **Reports** shows its maximum number of products and of searches for each month. When your store has 80% of a maximum, a note above all views tells you. Your search does not stop above the maximum.

- **Did you install Primrow from the Shopify App Store?** Then you select and pay the plan in Shopify. Click **Select a plan** or **Change the plan**. Shopify shows all plans, and then opens Primrow again. This part also shows the end of a trial, the end of a cancelled plan, and a smaller plan that starts later. A viewer sees the plan, but not the link.
  - **A new store** can prepare all in Primrow before it has a plan: the rules, the filters and the theme. Shoppers see the products of Shopify until you select a plan, and then get Primrow some seconds later. Sometimes Shopify needs some minutes more.
  - **When your plan ends,** your shoppers keep Primrow for 14 days. The note above all views tells the exact end. After it, your theme shows the products of Shopify, until you select a plan again. Your rules and filters stay.
  - **After you uninstall the app** and install it again, select the plan again. There are no 14 days then.
- **If not,** the operator of your Primrow server gives your store its plan. For a larger plan, ask the operator.

Does the view tell that Primrow did not count all searches of a day? Then your store reached [its maximum number of events](reports.md#tell-primrow-what-the-shoppers-do). Ask the operator of your Primrow server to examine the events. The cause can also be [false events](reports.md#see-what-the-shoppers-search).

The cart, the orders and the revenue stay at zero until you click **Count the cart and the orders**, at the end of this view. Shopify then asks you for a permission.

## History

Each click on **Publish** makes a version. Open **Changes** to see what is different from the version before it.

![Two versions. The page asks for a second click before the old version comes back.](pictures/history.png)

To go back to an old version:

1. Find the version, and click **Bring version … back**.
2. Read the message. It tells if you lose changes that nobody published.
3. Click **Confirm: bring version … back**. Shoppers then get the rules, the synonyms, the redirects and the filters of the old version without **Publish**. To stop, click **Keep the rules**.

Primrow keeps 100 versions. Each saved change uses a number, but only a publication is in this list.

## People and keys

| Role       | What the person can do                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **viewer** | Read all views                                                                                                                                |
| **editor** | Also change and publish the rules, the synonyms, the redirects and the filters, and change the order in the theme and the count of the orders |
| **owner**  | Also change the roles, invite people, make and delete keys, and delete webhooks                                                               |

The first person who opens the app is an owner, and so is the owner of the Shopify account. Each other person starts as an editor. To change this, an owner selects a different **Role**, and clicks **Save**.

**Invite a person without Shopify.** An owner writes the **Email**, selects a **Role**, and clicks **Invite**. Primrow sends no invitation, so give the person the address that the page shows. The form is there only when your server has [the sign-in without Shopify](people.md#sign-in-without-shopify). The list shows who invited each person, such as "invited by Olive Example". It shows nothing for a person who opened the app in Shopify without an invitation, and for an invitation from before Primrow recorded this.

**When a person leaves your company,** remove them in Shopify first. A person who can open your Shopify admin can also open Primrow. Then an owner stops the other way into Primrow, because Shopify does not do this:

- Remove the check mark in **Sign-in without Shopify**, and click **Save**.
- For a person with the mark **Invited**, click **Remove**, and then **Confirm: remove**.
- If the check mark is already off, select the role **viewer**, and click **Save**. If the person is a viewer already, there is nothing to save, and the page shows no message. Then look for the name after "invited by", "access from" and "made by" in the lists.

The page then tells you which people, which API keys and which webhooks this person leaves. **The message stays while something is left,** also when you change a different person, permit the sign-in of this person again, or open a different view. It goes when nothing is left, when the person is an owner again, when you click **Close the message**, or when you load the page again.

**The people who got access from this person keep it,** because they can work for you. These are the people whom this person invited, and the people to whom this person gave a higher role or the sign-in. The page names them with their roles. It also names the people who got access from these people. Primrow removes none of them, so examine if each of them still needs the access. The page tells this also when you change a person to editor or viewer.

**Examine also the role and the sign-in of each other person in the list.** Do this also when the page names no person, no key and no webhook, because Primrow does not know who changed a role before it recorded this.

**The list also shows where the access comes from,** such as "invited by Olive Example" or "access from Olive Example". The second one is the last person who gave a higher role or the sign-in. When this person is not in the list now, it shows "a person without access now", also when they removed their own entry. When a person before that one is gone, it shows "also from a person without access now".

"Access from" stays also when somebody takes a part of the access away, so the page can name a person who has nothing from the removed person now. It goes when the person is a viewer without a sign-in. A higher role or a new sign-in after that starts a new record.

At most 100 people can lead to an invitation, or to a higher role. The page tells you what to do then.

**The API keys of this person continue to operate,** because a website can use them. The page tells which keys the person made. It also names the keys of the people who got access from this person. It names them also when these people have no access now. Primrow deletes none of them:

1. Find out which website or program uses each key.
2. If one uses it, make a new key, and put it there.
3. Click **Delete** and **Confirm: delete** for the old key.

When you delete a key, its name goes out of the message. The other keys in the message still operate.

A person can also use a secret key that a different person made. If this person knew such a key, replace it too. Nobody can make or delete a key with a secret key.

If you remove a person and they come back later, they get a new entry in the list. Their old keys then still show "a person without access now".

**The webhooks of this person also continue.** A webhook sends a message to an address each time somebody publishes the rules. The message has no data of shoppers and no rules, only the number of the version. The page names the webhooks that this person made, also with a secret key, and those of the people who got access from them. It names them also after a lower role. Ask your developer if a program needs these messages. If not, click **Delete** and **Confirm: delete** below **Webhooks**. **A webhook stays when you delete the key that made it,** and the list then shows "made by a deleted key". The page cannot name a webhook from before Primrow recorded the maker, or from a key without a known maker. It also cannot know when a person used the key of a different person. So look at each address in the list.

**A lower role does not change the keys of a person.** A secret key can do more than an editor or a viewer. When you select one of these roles for a person, the page names the secret keys that come from them or from people who got access from them. If the person must not have this access, replace these keys as above. The page does not name public keys here, because they can only search and send events. It names them when you took away the sign-in of this person before.

**API keys** connect Primrow to a storefront or a program. For a Shopify theme, Primrow makes the key `Theme` itself. Do not delete it. When a developer asks you for a key, an owner writes a **Name**, selects the **Type**, and clicks **Create key**:

- **Public:** for the pages of your own storefront. All people can read it there, and it can only search and send events.
- **Secret:** only for the server of your developer. It can change the search of your store, for example the rules and the filters, so protect it as a password. Primrow shows it only one time. If you lose it, click **Delete** and **Confirm: delete**, and make a new one.

The list shows who made each key. It shows nothing for a key that Primrow made itself, and for a key from before Primrow recorded this. The page cannot name such a key when a person leaves, so examine it yourself.

**Webhooks** come from [a program of your developer](rules.md#get-a-message-for-each-publication). Only an owner sees this list, and only when the store has a webhook. It shows who made each one. It shows nothing for a webhook from before Primrow recorded this.

## If something is wrong

- **Shoppers see wrong products.** Is a rule the cause? [Bring the last good version back](#history). If not, [turn Primrow off in your theme](#turn-primrow-off-in-your-theme), and tell the person who operates the server.
- **Shoppers do not see your change.** Click **Publish**. If only a collection page is wrong, read [The usual collection pages of your theme](#the-usual-collection-pages-of-your-theme).
- **A product is not in the list.** Look at **Hidden products** and **Pinned, but not in this list**, below the products. In Shopify, the product must be active, in the Online Store, and in the market.
- **"A different person changed the rules at the same time."** Your last change is not saved. Look at the new list, then make the change again. The message stays after **Publish**. It goes when you make a change or open a list.
- **The report is empty.** Complete the [first steps](#first-steps). Without the consent in your cookie banner, Primrow does not count a shopper. Do you test your own shop? Then click **Accept** in the cookie banner, if your shop shows one. In a shop that you opened with **Preview store**, the bar of Shopify can cover this button: click **…** and **Hide bar** first.
- **"The search engine of Primrow does not operate."** Your theme shows the products of Shopify in that time. Tell the person who operates the server.
- **"The database of Primrow does not operate."** You cannot save your work. Shoppers can search for one hour at most, so tell the person who operates the server immediately.
- **"Primrow is stopped for your store."** The person who operates the server stopped Primrow for your store. Your theme shows the products of Shopify in that time. Ask this person for the reason. After the start, load the page again.
- **"Your shoppers get Primrow as soon as your store has a plan."** This is no fault. [Select a plan](#your-plan) when you are ready.
- **"The server does not answer."** Your theme then shows the products of Shopify. Load the page again after some minutes. If the message stays, tell the person who operates the server.
- **"Your last changes can be lost."** The app does not know if it saved them. Look for your last changes on the page, and make them again if they are not there.

**Do you need help?** It depends on the server:

- **We operate Primrow for you.** Write to [hello@umar.codes](mailto:hello@umar.codes). Give the address of your shop, the time, and the message that you saw. Do not send passwords, keys, or data about your customers.
- **You or your developer operate the server.** Read [Run Primrow on your own server](self-hosting.md), or [open an issue on GitHub](https://github.com/umxr/primrow/issues). All people can read an issue, so do not write secrets or details of your shop there. Did you find a security fault? [Send a private report](https://github.com/umxr/primrow/security/advisories/new).

## Turn Primrow off in your theme

Do this when shoppers see wrong products, and before you uninstall the app. It takes some minutes. Your rules stay in Primrow.

1. In the Shopify admin, open **Online Store** > **Themes**, and click **Edit theme**.
2. Select the search page in the list at the top. In the themes Dawn and Horizon, its name is **Search**.
3. Show the product list of the theme again: point to it on the left side, and click the eye. In Dawn and Horizon, its name is **Search results**.
4. Hide Primrow: find the section that contains **Products and filters**, point to it, and click its eye. Its name is **Apps** in Dawn, and **Section** in Horizon. If it also contains a different app, open the section and hide only **Products and filters**.
5. The page can have no products now, because the editor opens it without a search text. This is correct. Click **Save**. Then search for a product in your shop. You must see one list of products.
6. Do steps 2 to 4 for the collection pages. Here the editor must show one list of products. Click **Save**. The name of the product list is **Product grid** in Dawn, and **Collection** in Horizon. If your theme has more than one template for collections, do it for each one that has Primrow.
7. Open **App embeds** on the left side, and turn off the search suggestions of Primrow. If you turned off the suggestions of your theme, turn them on again. In Dawn, they are in **Theme settings** > **Search behavior**. Click **Save**.
8. Does Primrow [write the order of a collection to your theme](#the-usual-collection-pages-of-your-theme)? This does not stop with the steps above. In **Merchandising**, open **Collections that Primrow sorts in your theme**. Click each collection in this list, open **Order in your Shopify theme**, and click **Give the old order back**. The number must then be 0, usually after some seconds. If the app does not open, do this when the server operates again, and before you uninstall the app.

**Do not only uninstall the app.** You hid the product list of the theme when you added Primrow. Without step 3, shoppers then see a page without products.

### Turn Primrow on again

Do this after you turned Primrow off. Do it also when you uninstalled the app and installed it again, because the old section can still be in your theme. Do not use the links for the products in the app, because each click adds one more block.

1. Did you install the app again? Open it, and wait until **Primrow in your Shopify theme** shows **connected**.
2. In the Shopify admin, open **Online Store** > **Themes**, and click **Edit theme**.
3. Select the search page, and find the section that contains **Products and filters** on the left side. Is there no such section? Then [add Primrow to your theme](#add-primrow-to-your-theme) as the first time.
4. Look at the eye of this section. A crossed eye tells that the section is hidden: click it to show the section. Do the same with **Products and filters** in the section. Do not click an eye that is not crossed, because this hides the part.
5. Hide the product list of the theme on this page, if it is not hidden. Click **Save**.
6. Do steps 3 to 5 for each template for collections that had Primrow. The editor must show one list of products.
7. Open **App embeds** on the left side, turn on the search suggestions of Primrow, and click **Save**. Do you see two lists below the search field of your shop? Then turn off the suggestions of the theme.
8. Search for a product in your shop. You must see one list of products.
9. Did you give the old order of a collection back? Then select the collection in **Merchandising**, open [**Order in your Shopify theme**](#the-usual-collection-pages-of-your-theme), and click **Show this order in your theme**. Do this for each of these collections.

After a new installation, Shopify also asks for these permissions again, if you used them before:

- **The count of the orders:** open **Reports**, and click **Count the cart and the orders**. Until then, the reports get no new orders.
- **The order of a collection in your theme:** Shopify asks when you do step 9. If you did not give the old order back before the uninstall, open **Order in your Shopify theme** for this collection, and click **Give the permission**.
