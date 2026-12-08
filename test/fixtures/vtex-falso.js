// Tienda VTEX simulada para tests y para la demo sin internet.
const http = require('http');

function producto(id, nombre, precio, lista, { ean = null, cuotas = 0, stock = 1, marca = 'Marca' } = {}) {
  const inst = [{ PaymentSystemName: 'Visa', NumberOfInstallments: 1, Value: precio, InterestRate: 0, TotalValuePlusInterestRate: precio }];
  if (cuotas) inst.push({ PaymentSystemName: 'Visa', NumberOfInstallments: cuotas, Value: precio / cuotas, InterestRate: 0, TotalValuePlusInterestRate: precio });
  inst.push({ PaymentSystemName: 'Amex', NumberOfInstallments: 12, Value: (precio * 1.4) / 12, InterestRate: 40, TotalValuePlusInterestRate: precio * 1.4 });
  return {
    productId: id,
    productName: nombre,
    brand: marca,
    link: `https://tienda.example/${id}/p`,
    items: [{ itemId: `${id}0`, ean, images: [{ imageUrl: 'http://img.example/x.jpg' }], sellers: [{ sellerId: '1', commertialOffer: { Price: precio, ListPrice: lista, AvailableQuantity: stock, Installments: inst } }] }],
  };
}

const CATALOGO = [
  producto('101', 'Heladera No Frost 360 L Inverter', 999000, 1299000, { cuotas: 12, ean: '7790000000101' }),
  producto('102', 'Heladera Cíclica 250 L', 650000, 650000, { cuotas: 6 }),
  producto('103', 'Funda para heladera', 9000, 9000),
  producto('104', 'Heladera sin stock', 500000, 500000, { stock: 0 }),
  producto('105', 'Yerba mate con palo 1 kg', 5200, 5200, { ean: '7793704000805', cuotas: 3 }),
];

function crear({ sinEnvio = [], retiro = true } = {}) {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/robots.txt') return res.end('User-agent: *\nDisallow: /checkout/cart\n');
    if (u.pathname === '/api/catalog_system/pub/products/search') {
      const q = (u.searchParams.get('ft') || '').toLowerCase().split(/\s+/);
      const lista = CATALOGO.filter((p) => q.some((t) => p.productName.toLowerCase().includes(t)));
      res.statusCode = 206;
      return res.end(JSON.stringify(lista));
    }
    if (u.pathname === '/api/checkout/pub/orderForms/simulation' && req.method === 'POST') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const d = JSON.parse(b);
        res.end(
          JSON.stringify({
            items: d.items.map((it) => ({ id: it.id, availability: 'available' })),
            logisticsInfo: d.items.map((it, i) => ({
              itemIndex: i,
              slas: sinEnvio.includes(it.id) || d.postalCode === '9999'
                ? []
                : [
                    { name: 'Normal', deliveryChannel: 'delivery', price: d.postalCode === '8500' ? 1500000 : 2200000, shippingEstimate: '6bd' },
                    ...(retiro ? [{ name: 'Retiro', deliveryChannel: 'pickup-in-point', price: 0, shippingEstimate: '3bd', pickupStoreInfo: { friendlyName: 'Sucursal Viedma', address: { city: 'Viedma' } } }] : []),
                  ],
            })),
          })
        );
      });
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
}

module.exports = { crear, CATALOGO };
