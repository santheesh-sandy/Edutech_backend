// Collections that got a clearer name on 12 December 2026: the old collection is renamed, its documents and indexes stay
// as they are. Part of `npm run setup`; safe to run again (a collection that already has the new name is left alone).
export const NEW_NAMES = {
  careerHubRecords: 'registrationsAndStudents',
  onlinePayments: 'ccavenuePayments',
  qrPayments: 'upiQrPayments',
  websiteForms: 'websiteFormSubmissions',
  searchEntries: 'websiteSearchEntries',
  courseCapstones: 'courseCapstoneProjects',
  coupons: 'discountCoupons',
  emailLinks: 'accountEmailLinks',
  counters: 'numberCounters',
  rateLimits: 'requestLimits',
  'receiptFiles.files': 'paymentReceiptFiles.files', 'receiptFiles.chunks': 'paymentReceiptFiles.chunks',
  'formFiles.files': 'formAttachmentFiles.files', 'formFiles.chunks': 'formAttachmentFiles.chunks',
};

export async function renameCollections(db) {
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  const done = [];
  for (const [from, to] of Object.entries(NEW_NAMES)) {
    if (!names.has(from)) continue;
    if (names.has(to)) { // connecting creates the new collections empty: the old one takes that place
      if (await db.collection(to).findOne({})) {
        if (await db.collection(from).findOne({})) throw new Error(`Both "${from}" and "${to}" have documents. Nothing was renamed for them: check them in MongoDB first.`);
        await db.collection(from).drop(); // the old one is empty
        continue;
      }
      await db.collection(to).drop();
    }
    await db.collection(from).rename(to);
    done.push(`${from} → ${to}`);
  }
  return done;
}
