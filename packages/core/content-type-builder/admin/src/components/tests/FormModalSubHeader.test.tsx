import { getModalTitleSubHeader } from '../FormModalSubHeader';

describe('CTB | getModalTitleSubHeader', () => {
  it.each([undefined, null, 'null'])(
    'uses the field title when an attribute is created without a step (%p)',
    (step) => {
      expect(
        getModalTitleSubHeader({
          modalType: 'attribute',
          actionType: 'create',
          forTarget: 'contentType',
          step: step as string | undefined,
        })
      ).toBe('content-type-builder.modalForm.sub-header.attribute.create');
    }
  );

  it('uses the step title when a component attribute is created', () => {
    expect(
      getModalTitleSubHeader({
        modalType: 'attribute',
        actionType: 'create',
        forTarget: 'contentType',
        step: '1',
      })
    ).toBe('content-type-builder.modalForm.sub-header.attribute.create.step');
  });

  it('uses the edit title when an attribute is edited, whatever the step', () => {
    expect(
      getModalTitleSubHeader({
        modalType: 'attribute',
        actionType: 'edit',
        forTarget: 'contentType',
        step: '2',
      })
    ).toBe('content-type-builder.modalForm.sub-header.attribute.edit');
  });
});
