import { SpacePanel } from '../../../positions/PositionsCenter';
import { CoinBlock } from '../../../positions/coin-trade';
import { EXAMPLE_COINS_MORE, EXAMPLE_MONEY_MORE, EXAMPLE_PORTFOLIO, EXAMPLE_TOTALS_MORE } from '../../../positions/example';
import PortfolioHero from '../../../positions/PortfolioHero';
import { Card } from '../../../ui';
import { noop } from './common';
import '../../../../styles/positions-center.css';

/* ---------- Positions: the page's portfolio hero (hover its chart) and an example Space of open trades ---------- */

export default function PositionsPreview() {
  return (
    <div className="xr-positions pos-page" data-hue="positions">
      <PortfolioHero label="Portfolio value" figures={EXAMPLE_MONEY_MORE.figures} legs={EXAMPLE_MONEY_MORE.legs} portfolio={EXAMPLE_PORTFOLIO} portfolioLoading={false} />
      <Card className="pos-table" padding="none">
        <SpacePanel name="Main" current totals={EXAMPLE_TOTALS_MORE}>
          {EXAMPLE_COINS_MORE.map((coin) => (
            <CoinBlock key={coin.coin} coin={coin} layout="line" busy={null} free={null} onOpenPage={noop} onCloseCoin={noop} onCloseShare={noop}
              onTpsl={async () => false} onMargin={async () => false} onCancel={noop} />
          ))}
        </SpacePanel>
      </Card>
    </div>
  );
}
