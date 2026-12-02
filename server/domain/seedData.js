'use strict';

// Demo data only. Brands, names and prices are invented for this demo.
// Coordinates are approximate and only meant to make the store radius checks realistic.

const STORES = [
  { code: 'SAHEED', name: 'Jhatpat Saheed Nagar', colony: 'Saheed Nagar', lat: 20.2795, lng: 85.8395, radius_km: 3.5 },
  { code: 'PATIA', name: 'Jhatpat Patia', colony: 'Patia', lat: 20.3530, lng: 85.8200, radius_km: 3.5 },
  { code: 'NAYAPALLI', name: 'Jhatpat Nayapalli', colony: 'Nayapalli', lat: 20.3005, lng: 85.8130, radius_km: 3.5 },
];

// Areas the customer can pick from. The server decides if each one is served.
const AREAS = [
  { name: 'Saheed Nagar', lat: 20.2800, lng: 85.8400 },
  { name: 'Kharavela Nagar', lat: 20.2870, lng: 85.8460 },
  { name: 'Jaydev Vihar', lat: 20.2930, lng: 85.8330 },
  { name: 'Nayapalli', lat: 20.3005, lng: 85.8130 },
  { name: 'Acharya Vihar', lat: 20.2930, lng: 85.8110 },
  { name: 'Chandrasekharpur', lat: 20.3290, lng: 85.8140 },
  { name: 'Patia', lat: 20.3530, lng: 85.8200 },
  { name: 'Sailashree Vihar', lat: 20.2470, lng: 85.8000 },
  { name: 'Old Town', lat: 20.2440, lng: 85.8320 },
  { name: 'Khandagiri', lat: 20.2600, lng: 85.7750 },
];

const CATEGORIES = [
  { slug: 'dairy-eggs', name: 'Dairy & Eggs', emoji: '🥛', tint: '#E9F4FF', sort: 1 },
  { slug: 'staples', name: 'Atta, Rice & Dal', emoji: '🌾', tint: '#FFF4DC', sort: 2 },
  { slug: 'breakfast-bakery', name: 'Breakfast & Bakery', emoji: '🍞', tint: '#FFF0EE', sort: 3 },
  { slug: 'snacks', name: 'Snacks & Biscuits', emoji: '🍪', tint: '#FFF6E5', sort: 4 },
  { slug: 'beverages', name: 'Drinks & Juices', emoji: '🥤', tint: '#E9F8EE', sort: 5 },
  { slug: 'instant', name: 'Instant & Ready to Cook', emoji: '🍜', tint: '#FFF0F8', sort: 6 },
  { slug: 'personal-care', name: 'Personal Care', emoji: '🧴', tint: '#F3EEFF', sort: 7 },
  { slug: 'home-care', name: 'Home & Cleaning', emoji: '🧹', tint: '#EEF6FF', sort: 8 },
];

// [sku, name, brand, categorySlug, unit, mrp, price, emoji, bestseller]
const PRODUCTS = [
  ['MLK-001', 'Full Cream Milk', 'Sunhari', 'dairy-eggs', '500 ml', 34, 32, '🥛', 1],
  ['MLK-002', 'Toned Milk', 'Sunhari', 'dairy-eggs', '500 ml', 27, 26, '🥛', 0],
  ['MLK-003', 'Paneer Block', 'Padma', 'dairy-eggs', '200 g', 90, 82, '🧀', 0],
  ['MLK-004', 'Salted Butter', 'Padma', 'dairy-eggs', '100 g', 58, 54, '🧈', 0],
  ['MLK-005', 'Set Curd', 'Sunhari', 'dairy-eggs', '400 g', 45, 40, '🥣', 0],
  ['EGG-006', 'Brown Eggs Tray', 'Desi Ghar', 'dairy-eggs', '6 pcs', 48, 44, '🥚', 1],
  ['CHE-007', 'Cheese Slices', 'Tarang', 'dairy-eggs', '200 g', 135, 119, '🧀', 0],
  ['ATA-101', 'Whole Wheat Atta', 'Chakra Mill', 'staples', '5 kg', 275, 245, '🌾', 1],
  ['ATA-102', 'Refined Maida', 'Chakra Mill', 'staples', '1 kg', 52, 46, '🌾', 0],
  ['RIC-103', 'Steam Rice', 'Anjali', 'staples', '5 kg', 390, 355, '🍚', 0],
  ['RIC-104', 'Basmati Rice', 'Anjali Gold', 'staples', '1 kg', 189, 169, '🍚', 1],
  ['DAL-105', 'Toor Dal', 'Padma', 'staples', '1 kg', 175, 158, '🫘', 0],
  ['DAL-106', 'Yellow Moong Dal', 'Padma', 'staples', '500 g', 98, 89, '🫘', 0],
  ['OIL-107', 'Refined Sunflower Oil', 'Surabhi', 'staples', '1 L', 155, 139, '🛢️', 0],
  ['OIL-108', 'Kachi Ghani Mustard Oil', 'Surabhi', 'staples', '1 L', 180, 165, '🛢️', 0],
  ['SUG-109', 'Sugar', 'Sweetleaf', 'staples', '1 kg', 52, 47, '🍬', 0],
  ['SAL-110', 'Iodised Salt', 'Tarang', 'staples', '1 kg', 28, 25, '🧂', 0],
  ['BRD-201', 'Sandwich Bread', 'Kirti', 'breakfast-bakery', '400 g', 45, 42, '🍞', 1],
  ['BRD-202', 'Multigrain Bread', 'Kirti', 'breakfast-bakery', '400 g', 60, 55, '🍞', 0],
  ['BRK-203', 'Corn Flakes', 'Bhorer', 'breakfast-bakery', '475 g', 230, 205, '🥣', 0],
  ['BRK-204', 'Rolled Oats', 'Bhorer', 'breakfast-bakery', '1 kg', 165, 149, '🥣', 0],
  ['BRK-205', 'Pure Honey', 'Maya', 'breakfast-bakery', '500 g', 285, 259, '🍯', 0],
  ['BRK-206', 'Crunchy Peanut Butter', 'Maya', 'breakfast-bakery', '340 g', 219, 199, '🥜', 0],
  ['BRK-207', 'Suji Rusk', 'Kirti', 'breakfast-bakery', '300 g', 85, 78, '🥖', 0],
  ['BRK-208', 'Mixed Fruit Jam', 'Maya', 'breakfast-bakery', '500 g', 210, 189, '🍓', 0],
  ['SNK-301', 'Classic Salted Chips', 'Chatkaar', 'snacks', '52 g', 20, 20, '🥔', 1],
  ['SNK-302', 'Masala Chips', 'Chatkaar', 'snacks', '90 g', 40, 36, '🥔', 0],
  ['SNK-303', 'Salted Peanuts', 'Chatkaar', 'snacks', '200 g', 90, 79, '🥜', 0],
  ['SNK-304', 'Digestive Biscuits', 'Kirti', 'snacks', '250 g', 60, 54, '🍪', 0],
  ['SNK-305', 'Vanilla Cream Biscuit', 'Kirti', 'snacks', '120 g', 35, 30, '🍪', 0],
  ['SNK-306', 'Namkeen Mixture', 'Chatkaar', 'snacks', '400 g', 120, 105, '🥨', 0],
  ['SNK-307', 'Dark Chocolate 70%', 'Cocoa Bay', 'snacks', '90 g', 180, 159, '🍫', 0],
  ['SNK-308', 'Butter Popcorn', 'Pop Bloom', 'snacks', '70 g', 55, 49, '🍿', 0],
  ['BEV-401', 'Orange Juice', 'Zestio', 'beverages', '1 L', 120, 109, '🍊', 1],
  ['BEV-402', 'Mango Drink', 'Zestio', 'beverages', '200 ml', 20, 20, '🥭', 0],
  ['BEV-403', 'Green Tea Bags', 'Brewlane', 'beverages', '25 bags', 180, 159, '🍵', 0],
  ['BEV-404', 'Instant Coffee', 'Brewlane', 'beverages', '50 g', 185, 169, '☕', 0],
  ['BEV-405', 'Soda Water', 'Fizzora', 'beverages', '750 ml', 45, 40, '🫧', 0],
  ['BEV-406', 'Ginger Ale', 'Fizzora', 'beverages', '600 ml', 60, 55, '🥤', 0],
  ['BEV-407', 'Tender Coconut Water', 'Tender Nut', 'beverages', '200 ml', 45, 42, '🥥', 0],
  ['BEV-408', 'Masala Chai', 'Brewlane', 'beverages', '500 g', 260, 239, '🫖', 0],
  ['INS-501', 'Masala Instant Noodles', 'Noodlo', 'instant', '70 g', 20, 18, '🍜', 1],
  ['INS-502', 'Schezwan Veg Noodles', 'Noodlo', 'instant', '75 g', 20, 19, '🍜', 0],
  ['INS-503', 'Ready Poha Mix', 'Bhorer', 'instant', '180 g', 65, 58, '🍛', 0],
  ['INS-504', 'Upma Mix', 'Bhorer', 'instant', '170 g', 60, 54, '🍛', 0],
  ['INS-505', 'Penne Pasta', 'Pastella', 'instant', '500 g', 130, 115, '🍝', 0],
  ['INS-506', 'Tomato Ketchup', 'Ruby', 'instant', '500 g', 110, 99, '🍅', 0],
  ['INS-507', 'Eggless Mayonnaise', 'Pastella', 'instant', '250 g', 120, 105, '🥫', 0],
  ['INS-508', 'Pizza Base', 'Oven Crust', 'instant', '300 g', 99, 89, '🍕', 0],
  ['INS-509', 'Green Peas Frozen', 'Frostline', 'instant', '500 g', 85, 79, '🫛', 0],
  ['PER-601', 'Sandal Bath Soap (3 pack)', 'Neemra', 'personal-care', '3 x 75 g', 135, 119, '🧼', 0],
  ['PER-602', 'Anti Dandruff Shampoo', 'Silkera', 'personal-care', '340 ml', 320, 279, '🧴', 1],
  ['PER-603', 'Herbal Toothpaste', 'Dentwell', 'personal-care', '150 g', 110, 96, '🪥', 0],
  ['PER-604', 'Soft Toothbrush', 'Dentwell', 'personal-care', '2 pcs', 60, 52, '🪥', 0],
  ['PER-605', 'Oil Control Face Wash', 'Silkera', 'personal-care', '100 ml', 150, 129, '🧴', 0],
  ['PER-606', 'Hand Wash Refill', 'Neemra', 'personal-care', '750 ml', 180, 159, '🧼', 0],
  ['PER-607', 'Regular Sanitary Pads', 'Cosyday', 'personal-care', '10 pads', 70, 62, '🩹', 0],
  ['PER-608', 'Body Deodorant Spray', 'Breezo', 'personal-care', '150 ml', 249, 219, '💨', 0],
  ['HOM-701', 'Lemon Dishwash Liquid', 'Brightara', 'home-care', '500 ml', 120, 105, '🧽', 0],
  ['HOM-702', 'Detergent Powder', 'Brightara', 'home-care', '1 kg', 150, 129, '🧺', 1],
  ['HOM-703', 'Floral Floor Cleaner', 'Brightara', 'home-care', '1 L', 180, 159, '🧹', 0],
  ['HOM-704', 'Toilet Cleaner', 'Blufresh', 'home-care', '500 ml', 99, 89, '🚽', 0],
  ['HOM-705', 'Dish Scrub Pack', 'Brightara', 'home-care', '3 pcs', 45, 39, '🧽', 0],
  ['HOM-706', 'Medium Garbage Bags', 'Ghar Saathi', 'home-care', '30 pcs', 110, 99, '🗑️', 0],
  ['HOM-707', '2-ply Tissue Roll', 'Softpetal', 'home-care', '2 rolls', 60, 54, '🧻', 0],
  ['HOM-708', 'Jasmine Air Freshener', 'Breezo', 'home-care', '240 ml', 199, 179, '🌸', 0],
];

const COUPONS = [
  { code: 'JHATPAT50', kind: 'percent', value: 50, min_subtotal: 150, max_discount: 100 },
  { code: 'FLAT30', kind: 'flat', value: 30, min_subtotal: 249, max_discount: null },
];

const BANNERS = [
  { title: 'Fresh milk every morning', subtitle: 'Delivered in about 10 minutes', color: '#0E5E57', emoji: '🥛' },
  { title: 'Use JHATPAT50', subtitle: '50% off up to ₹100 on ₹150+', color: '#FF7A1A', emoji: '🎟️' },
  { title: 'Monsoon snack picks', subtitle: 'Chips, namkeen and chai', color: '#2B4C7E', emoji: '🍿' },
];

// Demo logins. These are published on purpose for the demo and go in the README only.
const STAFF = [
  { username: 'admin', password: 'admin123', role: 'admin', name: 'Demo Admin' },
  { username: 'store-saheed', password: 'store123', role: 'store', name: 'Saheed Nagar picker', store: 'SAHEED' },
  { username: 'store-patia', password: 'store123', role: 'store', name: 'Patia picker', store: 'PATIA' },
  { username: 'store-nayapalli', password: 'store123', role: 'store', name: 'Nayapalli picker', store: 'NAYAPALLI' },
  { username: 'rider-1', password: 'rider123', role: 'rider', name: 'Rider Ravi', rider: 'Ravi' },
  { username: 'rider-2', password: 'rider123', role: 'rider', name: 'Rider Sunita', rider: 'Sunita' },
];

const RIDERS = ['Ravi', 'Sunita'];

module.exports = { STORES, AREAS, CATEGORIES, PRODUCTS, COUPONS, BANNERS, STAFF, RIDERS };
