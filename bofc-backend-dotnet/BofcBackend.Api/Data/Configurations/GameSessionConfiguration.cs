using BofcBackend.Api.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace BofcBackend.Api.Data.Configurations;

public class GameSessionConfiguration : IEntityTypeConfiguration<GameSession>
{
    public void Configure(EntityTypeBuilder<GameSession> builder)
    {
        builder.ToTable("game_sessions");
        builder.HasKey(s => s.Id);
        builder.Property(s => s.Id).HasColumnName("id").ValueGeneratedNever();
        builder.Property(s => s.PlayerId).HasColumnName("player_id").IsRequired();
        builder.Property(s => s.Seed).HasColumnName("seed").IsRequired();
        builder.Property(s => s.IssuedAt).HasColumnName("issued_at").IsRequired();
        builder.Property(s => s.ClosedAt).HasColumnName("closed_at");
        builder.Property(s => s.Outcome).HasColumnName("outcome").HasMaxLength(300);

        builder.HasOne(s => s.Player)
            .WithMany()
            .HasForeignKey(s => s.PlayerId)
            .OnDelete(DeleteBehavior.Cascade);

        // Rate limiting counts a player's recent sessions.
        builder.HasIndex(s => new { s.PlayerId, s.IssuedAt });
    }
}
