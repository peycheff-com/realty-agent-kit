// Independent arithmetic checker for the public cash resale schedule.
// Bounds make every product exact in IEEE 754. A positive residual of
// half a euro is allowed. A negative one would round a tie downward.
// Keep this function self-contained. It also runs inside the offline app.
export function certifyQuote(quote) {
  const policies = {
    bg: [300,75,950], gr: [309,145,1400], si: [0,45,1100],
    rs: [0,40,850], mk: [0,65,700],
  };
  const id = quote?.input?.corridorId;
  const price = quote?.input?.askingEur;
  const euros = n => Number.isSafeInteger(n) && n >= 15000 && n <= 12000000;
  if (quote?.complete !== true || !euros(price) || typeof id !== 'string'
      || !/^(?:bg|gr|si|rs|mk)-[a-z]{2,20}$/.test(id)) return 'missing_facts';
  const country = id.slice(0,2);
  if (quote.country?.code !== country.toUpperCase() || quote.corridor?.id !== id) return 'location';
  const [tax,registry,allowance] = policies[country];
  function rounded(line, base, rate) {
    if (!Number.isSafeInteger(line) || line < 0 || line > 12000000) return false;
    const residual = 10000 * line - base * rate;
    return residual > -5000 && residual <= 5000;
  }
  function check(price, c) {
    return c?.askingEur === price && c.taxableEur === price && c.estimate === true &&
      c.calculation?.unit === 'EUR' && c.calculation.rounding === 'half_up_per_item' &&
      c.calculation.transferBps === tax && c.calculation.notaryBps === registry &&
      c.agencyEur === 0 && c.otherEur === 0 && c.legalAndTechnicalEur === allowance &&
      rounded(c.transferTaxEur,price,tax) && rounded(c.notaryAndRegistryEur,price,registry) &&
      c.closingCostsEur === c.transferTaxEur + c.notaryAndRegistryEur + allowance &&
      c.allInEur === price + c.closingCostsEur;
  }
  if (!check(price,quote.closing)) return 'cost_lines';
  const bound = quote.ceiling;
  if (bound === undefined) return null;
  if (!euros(bound?.budgetEur)) return 'budget';
  const { maxOfferEur: cap, budgetEur: budget, closing } = bound;
  // Positive bases, split remainder at 5000. No search and no floating rates.
  function total(base) {
    const line = bps => {
      const amount = base*bps;
      const remainder = amount % 10000;
      return (amount-remainder)/10000 + Number(remainder >= 5000);
    };
    return base + line(tax) + line(registry) + allowance;
  }
  if (cap === null) {
    return bound.reason === 'below_price_range' && bound.minimumTotalEur === total(15000)
      && bound.minimumTotalEur > budget && !closing ? null : 'minimum';
  }
  if (!euros(cap) || !check(cap,closing)) return 'offer_lines';
  if (closing.allInEur > budget || budget - closing.allInEur !== bound.remainingEur) return 'over_budget';
  if (total(cap+1) !== bound.nextTotalEur || bound.nextTotalEur <= budget) return 'next_euro';
  return null;
}
