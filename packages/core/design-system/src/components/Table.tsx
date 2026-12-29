import * as Base from '@strapi/design-system-base';
import { styled } from 'styled-components';

import { mapElements } from '../utils';

/**
 * The parts of the table that number their children. The original also gives the numbers to
 * fragments, which React 19 reports as an error.
 */
const RawThead = ({ children, ...props }: Base.RawTheadProps) => (
  <thead {...props}>{mapElements(children, () => ({ 'aria-rowindex': 1 }))}</thead>
);

const RawTbody = ({ children, ...props }: Base.RawTbodyProps) => (
  <tbody {...props}>{mapElements(children, (index) => ({ 'aria-rowindex': index + 2 }))}</tbody>
);

const RawTr = ({ children, ...props }: Base.RawTrProps) => (
  <Base.Box tag="tr" {...props}>
    {mapElements(children, (index) => ({
      'aria-colindex': index + 1,
      coords: { col: index + 1, row: props['aria-rowindex'] },
    }))}
  </Base.Box>
);

const Thead = styled(RawThead)`
  border-bottom: 1px solid ${({ theme }) => theme.colors.neutral150};
` as unknown as typeof Base.Thead;

const Tbody = styled(RawTbody)`
  & tr:last-of-type {
    border-bottom: none;
  }

  & tr:hover {
    background: ${({ theme }) => theme.colors.neutral100};
  }
` as unknown as typeof Base.Tbody;

const Tr = styled(RawTr)`
  border-bottom: 1px solid ${({ theme }) => theme.colors.neutral150};

  & td,
  & th {
    padding: ${({ theme }) => theme.spaces[4]};
  }

  & td:first-of-type,
  & th:first-of-type {
    padding: 0 ${({ theme }) => theme.spaces[1]};
  }

  & th {
    padding-top: 0;
    padding-bottom: 0;
    height: 4.8rem;
  }
` as unknown as typeof Base.Tr;

export { RawTbody, RawThead, RawTr, Tbody, Thead, Tr };
