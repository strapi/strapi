'use strict';

/**
 * Creates a shelf related to more books than the bind parameter limit of SQLite (32,766): the
 * books in batches, then the join rows with one batch insert, as no route links that many
 * entries at once.
 */
module.exports = {
  actions: {
    async seedShelf({ strapi }, { shelfUid, bookUid, count }) {
      const shelf = await strapi.db.query(shelfUid).create({
        data: { label: 'Large shelf', documentId: 'large-shelf' },
      });

      const books = Array.from({ length: count }, (_, index) => ({
        label: `Book ${index}`,
        secretNote: `Note ${index}`,
        documentId: `large-book-${index}`,
      }));

      for (let index = 0; index < books.length; index += 1000) {
        await strapi.db.query(bookUid).createMany({ data: books.slice(index, index + 1000) });
      }

      const bookIds = (await strapi.db.query(bookUid).findMany({ select: ['id'] })).map(
        (book) => book.id
      );

      const { joinTable } = strapi.db.metadata.get(shelfUid).attributes.books;
      const rows = bookIds.map((bookId, index) => ({
        [joinTable.joinColumn.name]: shelf.id,
        [joinTable.inverseJoinColumn.name]: bookId,
        ...(joinTable.orderColumnName ? { [joinTable.orderColumnName]: index + 1 } : {}),
      }));

      await strapi.db.connection.batchInsert(joinTable.name, rows, 500);

      return { books: bookIds.length };
    },
  },
};
