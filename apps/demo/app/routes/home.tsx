import { Link } from "react-router";

const SEARCHES = [
  ["coffee", "a good list to change later"],
  ["snowbord", "a typing error"],
  ["couch", "a synonym, because no product has this word"],
  ["warm jacket", "words from the title and the description"],
];

export default function Home() {
  return (
    <>
      <title>Primrow demo: search and merchandising for shops</title>
      <h1>Be a shopper, then be the merchant</h1>
      <p>
        Primrow is open source search and merchandising for online shops. This shop has 300 invented
        products. Try it in one minute, without an account.
      </p>
      <ol className="steps">
        <li>
          <h2>Search as a shopper</h2>
          <p>Write in the field above, or start with one of these:</p>
          <ul className="searches">
            {SEARCHES.map(([q = "", reason]) => (
              <li key={q}>
                <Link to={`/search?q=${encodeURIComponent(q)}`}>{q}</Link> <span>{reason}</span>
              </li>
            ))}
          </ul>
        </li>
        <li>
          <h2>Change the order as the merchant</h2>
          <p>Below each product, you can pin, boost, bury or hide it.</p>
        </li>
        <li>
          <h2>Compare</h2>
          <p>One switch shows the same search without and with your rule.</p>
        </li>
      </ol>
      <p>Only you see your rules, and they are gone when you close or reload the page.</p>
    </>
  );
}
