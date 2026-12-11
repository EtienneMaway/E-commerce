import { marginState } from '../lib/price-margin';

describe('marginState', () => {
  it('above the cost is profit', () => expect(marginState(25, 20)).toBe('profit'));
  it('the same price is break-even', () => expect(marginState(20, 20)).toBe('even'));
  it('a rounding hair away still counts as the same price', () => expect(marginState(19.99999, 20)).toBe('even'));
  it('below the cost is a loss', () => expect(marginState(18, 20)).toBe('loss'));
  it('no known cost never warns', () => expect(marginState(5, 0)).toBe('profit'));
});
