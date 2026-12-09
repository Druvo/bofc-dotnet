using BofcBackend.Api.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace BofcBackend.Api.Data.Configurations;

public class GameScoreConfiguration : IEntityTypeConfiguration<GameScore>
{
    public void Configure(EntityTypeBuilder<GameScore> builder)
    {
        builder.ToTable("game_scores");
        builder.HasKey(s => s.Id);
        builder.Property(s => s.Id).HasColumnName("id").ValueGeneratedOnAdd();
        builder.Property(s => s.PlayerId).HasColumnName("player_id").IsRequired();
        builder.Property(s => s.Score).HasColumnName("score").IsRequired();
        builder.Property(s => s.Touches).HasColumnName("touches").IsRequired();
        builder.Property(s => s.BestCombo).HasColumnName("best_combo").IsRequired();
        builder.Property(s => s.Approved).HasColumnName("approved").IsRequired();

        builder.Property(s => s.CreatedBy).HasColumnName("created_by").IsRequired();
        builder.Property(s => s.CreatedDate).HasColumnName("created_date").IsRequired();
        builder.Property(s => s.LastModifiedBy).HasColumnName("last_modified_by");
        builder.Property(s => s.UpdatedDate).HasColumnName("updated_date");

        builder.HasOne(s => s.Player)
            .WithMany()
            .HasForeignKey(s => s.PlayerId)
            .OnDelete(DeleteBehavior.Cascade);

        // The leaderboard groups by player and filters by date.
        builder.HasIndex(s => new { s.PlayerId, s.Score });
        builder.HasIndex(s => s.CreatedDate);
    }
}
