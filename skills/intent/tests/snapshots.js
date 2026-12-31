const page = (url, title, tree) =>
  [
    '### Page',
    `- Page URL: ${url}`,
    ...(title ? [`- Page Title: ${title}`] : []),
    '### Snapshot',
    '```yaml',
    tree.trim(),
    '```',
  ].join('\n');

export const PIZZA = page(
  'https://httpbin.org/forms/post',
  '',
  `
- generic [ref=e2] [box=8,16,740,599]:
  - paragraph [ref=e3] [box=8,16,740,21]:
    - generic [ref=e4] [box=8,17,262,18]:
      - text: "Customer name:"
      - textbox "Customer name:" [ref=e5] [box=117,16,153,21]
  - paragraph [ref=e6] [box=8,53,740,21]:
    - generic [ref=e7] [box=8,54,228,18]:
      - text: "Telephone:"
      - textbox "Telephone:" [ref=e8] [box=83,53,153,21]
  - group "Pizza Size" [ref=e12] [box=10,127,736,160]:
    - paragraph [ref=e14] [box=24,167,708,20]:
      - generic [ref=e15] [box=24,169,62,18]:
        - radio "Small" [ref=e16] [box=29,170,13,13]
        - text: Small
    - paragraph [ref=e17] [box=24,203,708,20]:
      - generic [ref=e18] [box=24,205,79,18]:
        - radio "Medium" [checked] [ref=e19] [box=29,206,13,13]
        - text: Medium
  - paragraph [ref=e43] [box=8,594,740,21]:
    - button "Submit order" [ref=e44] [box=8,594,90,21]
`
);

export const MIXED = page(
  'http://127.0.0.1:8941/',
  'Test: page',
  `
- generic [active] [ref=e1] [box=8,8,740,3472]:
  - banner [ref=e2] [box=8,8,740,18]:
    - navigation [ref=e3] [box=8,8,740,18]:
      - link "Home" [ref=e4] [cursor=pointer] [box=8,8,39,18]:
        - /url: /x
  - main [ref=e5] [box=8,47,740,3432]:
    - 'heading "Demo \\"quoted\\" page: one" [level=1] [ref=e6] [box=8,47,740,37]'
    - generic [ref=e7] [box=8,106,740,21]:
      - generic [ref=e8] [box=8,107,195,18]:
        - text: Name
        - textbox "Name" [active] [ref=e9] [box=50,106,153,21]:
          - /placeholder: Full name
          - text: Ada -x
      - button "Send it" [ref=e10] [box=203,106,58,21]
    - text: Size
    - combobox "Size" [ref=e11] [box=36,127,66,19]:
      - option "Small" [box=0,0,0,0]
      - option "Medium" [selected] [box=0,0,0,0]
    - list [ref=e12] [box=8,162,740,42]:
      - listitem [ref=e13] [box=48,162,700,21]:
        - text: Lamp
        - button "Buy" [ref=e14] [box=89,162,39,21]
      - listitem [ref=e15] [box=48,183,700,21]:
        - text: Chair
        - button "Buy" [ref=e16] [box=88,183,39,21]
    - generic [ref=e17] [box=8,222,87,18]:
      - checkbox "Subscribe" [checked] [ref=e18] [box=12,223,13,13]
      - text: Subscribe
    - generic [ref=e19] [cursor=pointer] [box=8,240,740,18]: Gather catnip
    - table [ref=e20] [box=8,258,180,46]:
      - rowgroup [ref=e21] [box=10,260,176,42]:
        - row [ref=e22] [box=10,260,176,20]:
          - rowheader "Born" [ref=e23] [box=10,260,78,20]
          - cell "April 28, 1906" [ref=e24] [box=90,260,96,20]
        - row [ref=e25] [box=10,282,176,20]:
          - 'rowheader "Price: total" [ref=e26] [box=10,282,78,20]'
          - cell "$24.99" [ref=e27] [box=90,282,96,20]
    - paragraph [ref=e28] [box=8,320,740,18]:
      - text: Some bold text with a
      - link "new tab link" [ref=e29] [cursor=pointer] [box=154,320,79,18]:
        - /url: /second.html
      - text: inside.
    - button "Off" [disabled] [ref=e30] [box=8,354,34,21]
    - 'button "Edit: ''title''" [ref=e32] [box=88,354,23,21]': e
    - dialog "Cookies" [ref=e33] [box=8,391,740,55]:
      - paragraph [ref=e34] [box=8,391,740,18]: We use cookies.
      - button "Accept all" [ref=e35] [box=8,425,74,21]
    - alert [ref=e36] [box=8,446,740,18]: "Card declined: try \\"another\\""
    - paragraph [ref=e37] [box=8,3462,740,18]: Bottom text
`
);
